import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, symlink } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Effect, Layer } from "effect";
import type { Prompt } from "../core/delivery";
import { AgentProcess, AgentProcessLive } from "./agent-process";
import { parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import { AnnotationStore, annotationStoreDirectory } from "./annotation-store";
import { BunProxyLive } from "./bun-proxy";
import { parseCli } from "./cli-boundary";
import {
  DeliveryArtifacts,
  deliveryArtifactDirectory,
} from "./delivery-artifacts";
import { mcpHttpHandler } from "./mcp-http";
import { AgentMetadataLive } from "./mcp-tools";
import { ProxyService } from "./proxy-service";

const run = promisify(execFile);
const cli = resolve("packages/daemon/src/cli.ts");
const temporary = async (prefix: string) => {
  await mkdir(".frames/dist", { recursive: true });
  return mkdtemp(resolve(`.frames/dist/${prefix}-`));
};

test("delivery commands reject ambiguous origins/commands and never reflect tokens", () => {
  expect(parseCli(["send", "http://localhost:1234"], undefined)).toMatchObject({
    mode: { tag: "preview" },
  });
  expect(
    parseCli(["send", "http://localhost:1234", "--", "agent", "-p"], undefined),
  ).toMatchObject({ mode: { tag: "agent", argv: ["agent", "-p"] } });
  for (const args of [
    ["mcp", "http://user:secret@localhost"],
    ["mcp", "http://localhost/path"],
    ["send", "http://localhost", "--"],
    ["send", "http://localhost", "--", ""],
    ["send", "http://localhost", "--", "bad\0command"],
    ["mcp", "http://localhost", "--extra"],
  ])
    expect(() => parseCli(args, undefined)).toThrow("Usage:");
  expect(() =>
    parseCli(["mcp", "http://localhost"], undefined, "secret"),
  ).toThrow("Usage:");
});

test("send preview, local headless stdin and official stdio MCP use the running daemon only", async () => {
  const project = await temporary("delivery-daemon"),
    consumer = await temporary("delivery-client");
  const token = "delivery-contract-token".padEnd(32, "x");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* AnnotationStore;
        yield* store.create(sampleDraft(), parsePng(pngData));
        const http = yield* mcpHttpHandler;
        const proxy = yield* ProxyService;
        const handle = yield* proxy.start({
          upstream: "http://127.0.0.1:1",
          inspectorScript: "",
          mcpHandler: http,
          token,
        });
        yield* Effect.tryPromise(async () => {
          const env = { ...process.env, FRAMES_TOKEN: token };
          const preview = await run("bun", [cli, "send", handle.origin], {
            cwd: consumer,
            env,
            timeout: 15000,
          });
          expect(preview.stdout).toContain(sampleDraft().comment);
          expect(preview.stdout).toContain(sampleDraft().target.selector);
          expect(preview.stdout).not.toContain(token);
          const image = resolve(
            consumer,
            ".frames/delivery",
            `${sampleDraft().id}.png`,
          );
          expect(await readFile(image)).toEqual(Buffer.from(parsePng(pngData)));
          const promptFile = resolve(consumer, "prompt.txt");
          await run(
            "bun",
            [
              cli,
              "send",
              handle.origin,
              "--",
              process.execPath,
              "-e",
              "await Bun.write(process.argv[1], await Bun.stdin.text())",
              promptFile,
            ],
            { cwd: consumer, env, timeout: 15000 },
          );
          expect(await readFile(promptFile, "utf8")).toBe(
            preview.stdout.trimEnd() + "\n",
          );
          await expect(
            run(
              "bun",
              [
                cli,
                "send",
                handle.origin,
                "--",
                process.execPath,
                "-e",
                "await Bun.stdin.text(); process.exit(7)",
              ],
              { cwd: consumer, env, timeout: 15000 },
            ),
          ).rejects.toMatchObject({
            code: 1,
            stderr: expect.stringContaining("code 7"),
          });
          const client = new Client({ name: "stdio-contract", version: "1" });
          const transport = new StdioClientTransport({
            command: "bun",
            args: [cli, "mcp", handle.origin],
            cwd: consumer,
            env: Object.fromEntries(
              Object.entries(env).filter(
                (entry): entry is [string, string] =>
                  typeof entry[1] === "string",
              ),
            ),
            stderr: "pipe",
          });
          try {
            await client.connect(transport);
            expect((await client.listTools()).tools).toHaveLength(4);
            expect(
              (
                await client.callTool({
                  name: "get_annotation",
                  arguments: { id: sampleDraft().id },
                })
              ).content,
            ).toContainEqual({
              type: "image",
              mimeType: "image/png",
              data: pngData.slice("data:image/png;base64,".length),
            });
          } finally {
            await client.close();
          }
          expect(await readdir(resolve(consumer, ".frames"))).toEqual([
            "delivery",
          ]);
        });
        expect((yield* store.get(sampleDraft().id))?.status).toBe("pending");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          annotationStoreDirectory(project),
          AgentMetadataLive,
          BunProxyLive,
        ),
      ),
    ),
  );
}, 45000);

test("artifact adapter rejects symlink directories before writing", async () => {
  const project = await temporary("delivery-unsafe"),
    target = await temporary("delivery-target");
  await symlink(target, resolve(project, ".frames"), "dir");
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const artifacts = yield* DeliveryArtifacts;
      return yield* artifacts
        .save({
          annotation: {
            ...sampleDraft(),
            version: 1,
            status: "pending",
            screenshot: "shot.png",
            createdAt: "2026-11-09T00:00:00Z",
            replies: [],
          },
          png: parsePng(pngData),
        })
        .pipe(Effect.result);
    }).pipe(Effect.provide(deliveryArtifactDirectory(project))),
  );
  expect(result._tag).toBe("Failure");
  expect(await readdir(target)).toEqual([]);
});

test("agent process reports spawn failure and scope termination stops a real child", async () => {
  const project = await temporary("agent-process"),
    pidFile = resolve(project, "pid.txt");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const agent = yield* AgentProcess;
        expect(
          (yield* agent
            .start([resolve(project, "absent")], "prompt" as Prompt)
            .pipe(Effect.result))._tag,
        ).toBe("Failure");
        yield* agent.start(
          [
            process.execPath,
            "-e",
            "await Bun.write(process.argv[1], String(process.pid)); await Bun.stdin.text(); setInterval(() => {}, 1000)",
            pidFile,
          ],
          "prompt" as Prompt,
        );
        yield* Effect.tryPromise(async () => {
          for (let attempt = 0; attempt < 100; attempt++) {
            try {
              await readFile(pidFile);
              return;
            } catch (error) {
              if (
                !(
                  error &&
                  typeof error === "object" &&
                  "code" in error &&
                  error.code === "ENOENT"
                )
              )
                throw error;
              await new Promise((done) => setTimeout(done, 10));
            }
          }
          throw new Error("Child did not start");
        });
      }),
    ).pipe(Effect.provide(AgentProcessLive)),
  );
  const pid = Number(await readFile(pidFile, "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
});
