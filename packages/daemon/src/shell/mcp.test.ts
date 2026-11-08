import { expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Effect, Layer } from "effect";
import { AgentGateway, AgentGatewayLive } from "./agent-gateway";
import { parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import { AnnotationStore, annotationStoreDirectory } from "./annotation-store";
import { BunProxyLive } from "./bun-proxy";
import { mcpHttpHandler } from "./mcp-http";
import {
  AgentMetadataLive,
  localToolHandler,
  makeMcpServer,
  tools,
} from "./mcp-tools";
import { parseOrigin } from "./proxy-boundary";
import { ProxyService } from "./proxy-service";

test("official SDK in-memory client exposes exactly four tools and persists apply/reply/context", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/mcp-tools-"));
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* AnnotationStore;
        yield* store.create(sampleDraft(), parsePng(pngData));
        const call = yield* localToolHandler;
        const server = makeMcpServer(call),
          client = new Client({ name: "contract-client", version: "1" });
        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        yield* Effect.tryPromise(async () => {
          try {
            await server.connect(serverTransport);
            await client.connect(clientTransport);
            const listed = await client.listTools();
            expect(listed.tools.map((tool) => tool.name)).toEqual([
              "list_annotations",
              "get_annotation",
              "mark_applied",
              "reply",
            ]);
            expect(
              tools.find((tool) => tool.name === "get_annotation")?.inputSchema
                .properties,
            ).toHaveProperty("id");
            const id = sampleDraft().id;
            const list = await client.callTool({
              name: "list_annotations",
              arguments: {},
            });
            expect(list.structuredContent).toMatchObject({
              annotations: [{ id, status: "pending" }],
            });
            const context = await client.callTool({
              name: "get_annotation",
              arguments: { id },
            });
            expect(context.structuredContent).toMatchObject({
              annotation: { id, target: { selector: "#target" } },
            });
            expect(context.content).toContainEqual({
              type: "image",
              mimeType: "image/png",
              data: pngData.slice("data:image/png;base64,".length),
            });
            expect(
              (
                await client.callTool({
                  name: "reply",
                  arguments: { id, comment: "Implemented change" },
                })
              ).isError,
            ).not.toBe(true);
            const applied = await client.callTool({
              name: "mark_applied",
              arguments: { id },
            });
            expect(applied.structuredContent).toMatchObject({
              annotation: {
                status: "applied",
                replies: [{ comment: "Implemented change" }],
              },
            });
            expect(
              (
                await client.callTool({
                  name: "reply",
                  arguments: { id, comment: " " },
                })
              ).isError,
            ).toBe(true);
            expect(
              (
                await client.callTool({
                  name: "get_annotation",
                  arguments: { id: "../escape" },
                })
              ).isError,
            ).toBe(true);
            expect(
              (await client.callTool({ name: "unknown", arguments: {} }))
                .isError,
            ).toBe(true);
          } finally {
            await client.close();
            await server.close();
          }
        });
        const persisted = yield* store.get(sampleDraft().id);
        expect(persisted?.status).toBe("applied");
        expect(persisted?.replies).toHaveLength(1);
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(annotationStoreDirectory(project), AgentMetadataLive),
      ),
    ),
  );
});

test("official SDK HTTP transport works on Bun behind token and origin gates", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/mcp-http-"));
  const token = "mcp-contract-token-".padEnd(32, "x");
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* AnnotationStore;
        yield* store.create(sampleDraft(), parsePng(pngData));
        const http = yield* mcpHttpHandler;
        const proxy = yield* ProxyService;
        const handle = yield* proxy.start({
          upstream: "http://127.0.0.1:1",
          inspectorScript: "/* inspector */",
          mcpHandler: http,
          token,
        });
        yield* Effect.tryPromise(async () => {
          expect(
            (await fetch(`${handle.origin}/__frames/mcp`, { method: "POST" }))
              .status,
          ).toBe(401);
          expect(
            (
              await fetch(`${handle.origin}/__frames/mcp`, {
                method: "POST",
                headers: {
                  "x-frames-token": token,
                  origin: "http://foreign.test",
                },
              })
            ).status,
          ).toBe(403);
        });
        const gateway = yield* AgentGateway;
        const connection = yield* gateway.connect(
          parseOrigin(handle.origin),
          token,
        );
        expect((yield* connection.list).map((item) => item.id)).toEqual([
          sampleDraft().id,
        ]);
        const context = yield* connection.get(sampleDraft().id);
        expect(context.annotation.target.selector).toBe("#target");
        expect(context.png).toEqual(parsePng(pngData));
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          annotationStoreDirectory(project),
          AgentMetadataLive,
          BunProxyLive,
          AgentGatewayLive,
        ),
      ),
    ),
  );
});
