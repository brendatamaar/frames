import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { decodeVariantResponse } from "@frames/protocol/schema";
import type { VariantView } from "@frames/protocol/types";
import { Effect, Layer } from "effect";
import { label, variantId } from "../core/variant";
import { AgentProcessLive } from "./agent-process";
import { parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import { AnnotationStore, annotationStoreDirectory } from "./annotation-store";
import { BunProxyLive } from "./bun-proxy";
import { deliveryArtifactDirectory } from "./delivery-artifacts";
import { GitWorkspace, gitWorkspaceDirectory } from "./git-workspace";
import { variantManager } from "./variant-manager";
import { VariantPortLive } from "./variant-port";
import { VariantReadinessLive } from "./variant-readiness";

const run = promisify(execFile);
const git = async (project: string, ...args: string[]) =>
  (await run("git", args, { cwd: project })).stdout;
async function project() {
  await mkdir(".frames/dist", { recursive: true });
  const root = await mkdtemp(resolve(".frames/dist/variant-project-"));
  await writeFile(resolve(root, ".gitignore"), ".frames/\nnode_modules/\n");
  await writeFile(resolve(root, "message.txt"), "original");
  await git(root, "init");
  await git(root, "add", ".");
  await git(
    root,
    "-c",
    "user.name=Frames Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-m",
    "fixture",
  );
  return root;
}
test("real Git workspace owns cleanup, applies new/tracked changes and protects dirty originals", async () => {
  const root = await project();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const gitService = yield* GitWorkspace;
        const workspace = yield* gitService.create(
          variantId(`v_${"a".repeat(16)}`),
        );
        yield* Effect.tryPromise(async () => {
          await writeFile(resolve(workspace.path, "message.txt"), "selected");
          await writeFile(resolve(workspace.path, "new.txt"), "new file");
          await writeFile(resolve(root, "message.txt"), "user change");
        });
        expect(
          (yield* gitService.pick(workspace).pipe(Effect.result))._tag,
        ).toBe("Failure");
        expect(
          yield* Effect.promise(() =>
            readFile(resolve(root, "message.txt"), "utf8"),
          ),
        ).toBe("user change");
        yield* Effect.promise(() =>
          writeFile(resolve(root, "message.txt"), "original"),
        );
        yield* gitService.pick(workspace);
        expect(
          yield* Effect.promise(() =>
            readFile(resolve(root, "message.txt"), "utf8"),
          ),
        ).toBe("selected");
        expect(
          yield* Effect.promise(() =>
            readFile(resolve(root, "new.txt"), "utf8"),
          ),
        ).toBe("new file");
      }),
    ).pipe(Effect.provide(gitWorkspaceDirectory(root))),
  );
  expect(
    (await git(root, "worktree", "list", "--porcelain")).match(/^worktree /gm),
  ).toHaveLength(1);
  expect((await git(root, "branch", "--list", "frames/*")).trim()).toBe("");
});

test("real variants clean processes, ports and worktrees on discard, crash, startup failure and daemon scope shutdown", async () => {
  const root = await project();
  let views: readonly VariantView[] = [],
    errors: string[] = [];
  const origins: string[] = [],
    pids: number[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const annotations = yield* AnnotationStore;
        yield* annotations.create(sampleDraft(), parsePng(pngData));
        const manager = yield* variantManager({
          inspectorScript: "/* inspector */",
        });
        const connection = manager.connect((message) => {
          const response = decodeVariantResponse(JSON.parse(message));
          if (response.tag === "variants/snapshot") views = response.variants;
          else errors.push(response.message);
        });
        const create = async (
          name: string,
          agent: string,
          dev = "await Bun.write('.frames/dev-pid', String(process.pid)); const server=Bun.serve({hostname:'127.0.0.1',port:Number(process.env.PORT),fetch:()=>new Response('variant')});",
        ) => {
          await connection.receive(
            JSON.stringify({
              tag: "variant/create",
              label: label(name),
              dev: [process.execPath, "-e", dev],
              agent: [process.execPath, "-e", agent],
            }),
          );
          const view = views.find((view) => view.label === name);
          if (!view) throw new Error("Missing variant view");
          return view;
        };
        yield* Effect.tryPromise(async () => {
          // mkdir before dev log write, and keep runtime files ignored.
          const dev =
            "await Bun.write('.frames/dev-pid',String(process.pid)); Bun.serve({hostname:'127.0.0.1',port:Number(process.env.PORT),fetch:()=>new Response('variant')});";
          const running = await create(
            "discard",
            "await Bun.stdin.text(); setInterval(()=>{},1000)",
            dev,
          );
          expect(running.tag).toBe("running");
          if (running.tag !== "running")
            throw new Error("Variant did not start");
          origins.push(running.origin);
          expect(await (await fetch(running.origin)).text()).toBe("variant");
          pids.push(
            Number(
              await readFile(
                resolve(
                  root,
                  ".frames/variants",
                  running.id,
                  ".frames/dev-pid",
                ),
                "utf8",
              ),
            ),
          );
          await connection.receive(
            JSON.stringify({ tag: "variant/discard", id: running.id }),
          );
          await expect(fetch(running.origin)).rejects.toThrow();
          const crashed = await create(
            "crash",
            "await Bun.stdin.text(); process.exit(7)",
            dev,
          );
          for (
            let i = 0;
            i < 100 &&
            views.find((view) => view.id === crashed.id)?.tag !== "failed";
            i++
          )
            await new Promise((done) => setTimeout(done, 20));
          expect(views.find((view) => view.id === crashed.id)?.tag).toBe(
            "failed",
          );
          // Cleanup can complete just after the failed-state publication.
          for (
            let i = 0;
            i < 100 &&
            (await git(root, "worktree", "list", "--porcelain")).includes(
              crashed.id,
            );
            i++
          )
            await new Promise((done) => setTimeout(done, 20));
          expect(
            await git(root, "worktree", "list", "--porcelain"),
          ).not.toContain(crashed.id);
          const devCrash = await create(
            "dev-crash",
            "await Bun.stdin.text()",
            dev,
          );
          const devPid = Number(
            await readFile(
              resolve(root, ".frames/variants", devCrash.id, ".frames/dev-pid"),
              "utf8",
            ),
          );
          process.kill(devPid, "SIGTERM");
          for (
            let i = 0;
            i < 100 &&
            views.find((view) => view.id === devCrash.id)?.tag !== "failed";
            i++
          )
            await new Promise((done) => setTimeout(done, 20));
          expect(views.find((view) => view.id === devCrash.id)?.tag).toBe(
            "failed",
          );
          const failed = await create(
            "startup",
            "await Bun.stdin.text()",
            "process.exit(9)",
          );
          expect(failed.tag).toBe("failed");
          const shutdown = await create(
            "shutdown",
            "await Bun.stdin.text(); setInterval(()=>{},1000)",
            dev,
          );
          expect(shutdown.tag).toBe("running");
          if (shutdown.tag === "running") {
            origins.push(shutdown.origin);
            pids.push(
              Number(
                await readFile(
                  resolve(
                    root,
                    ".frames/variants",
                    shutdown.id,
                    ".frames/dev-pid",
                  ),
                  "utf8",
                ),
              ),
            );
          }
          expect(errors).toEqual([]);
          await connection.dispose();
        });
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          annotationStoreDirectory(root),
          gitWorkspaceDirectory(root),
          AgentProcessLive,
          BunProxyLive,
          VariantPortLive,
          VariantReadinessLive,
          deliveryArtifactDirectory(root),
        ),
      ),
    ),
  );
  for (const origin of origins) await expect(fetch(origin)).rejects.toThrow();
  for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  expect(
    (await git(root, "worktree", "list", "--porcelain")).match(/^worktree /gm),
  ).toHaveLength(1);
  expect((await git(root, "branch", "--list", "frames/*")).trim()).toBe("");
}, 30000);

test("picking one ready variant applies its patch and releases every candidate", async () => {
  const root = await project();
  let views: readonly VariantView[] = [];
  const origins: string[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const annotations = yield* AnnotationStore;
        yield* annotations.create(sampleDraft(), parsePng(pngData));
        const manager = yield* variantManager({ inspectorScript: "" });
        const connection = manager.connect((message) => {
          const result = decodeVariantResponse(JSON.parse(message));
          if (result.tag === "variants/snapshot") views = result.variants;
          else throw new Error(result.message);
        });
        yield* Effect.tryPromise(async () => {
          for (const name of ["one", "two"]) {
            await connection.receive(
              JSON.stringify({
                tag: "variant/create",
                label: name,
                dev: [
                  process.execPath,
                  "-e",
                  "Bun.serve({hostname:'127.0.0.1',port:Number(process.env.PORT),fetch:()=>new Response('preview')})",
                ],
                agent: [
                  process.execPath,
                  "-e",
                  `await Bun.stdin.text(); await Bun.write('message.txt', '${name}'); await Bun.write('added.txt', 'new file');`,
                ],
              }),
            );
          }
          for (
            let i = 0;
            i < 100 &&
            views.filter((view) => view.tag === "ready").length !== 2;
            i++
          )
            await new Promise((done) => setTimeout(done, 20));
          expect(views.map((view) => view.tag)).toEqual(["ready", "ready"]);
          for (const view of views)
            if (view.tag === "ready") origins.push(view.origin);
          await connection.receive(
            JSON.stringify({ tag: "variant/pick", id: views[0].id }),
          );
          expect(views).toEqual([]);
          expect(await readFile(resolve(root, "message.txt"), "utf8")).toBe(
            "one",
          );
          expect(await readFile(resolve(root, "added.txt"), "utf8")).toBe(
            "new file",
          );
          expect(
            (await git(root, "worktree", "list", "--porcelain")).match(
              /^worktree /gm,
            ),
          ).toHaveLength(1);
          for (const origin of origins)
            await expect(fetch(origin)).rejects.toThrow();
          await connection.dispose();
        });
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          annotationStoreDirectory(root),
          gitWorkspaceDirectory(root),
          AgentProcessLive,
          BunProxyLive,
          VariantPortLive,
          VariantReadinessLive,
          deliveryArtifactDirectory(root),
        ),
      ),
    ),
  );
});

test("worktree acquisition never removes a preexisting branch on collision", async () => {
  const root = await project(),
    id = variantId(`v_${"b".repeat(16)}`);
  await git(root, "branch", `frames/${id}`);
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const workspaces = yield* GitWorkspace;
        expect((yield* workspaces.create(id).pipe(Effect.result))._tag).toBe(
          "Failure",
        );
      }),
    ).pipe(Effect.provide(gitWorkspaceDirectory(root))),
  );
  expect((await git(root, "branch", "--list", `frames/${id}`)).trim()).toBe(
    `frames/${id}`,
  );
});
