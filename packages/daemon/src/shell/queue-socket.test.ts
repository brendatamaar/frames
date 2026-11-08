import { expect, test } from "bun:test";
import { mkdir, mkdtemp } from "node:fs/promises";
import { resolve } from "node:path";
import { decodeQueueResponse } from "@frames/protocol/schema";
import type { QueueResponse } from "@frames/protocol/types";
import type { WebSocketOptions } from "bun";
import { Effect } from "effect";
import { AgentStore } from "./agent-store";
import { parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import { AnnotationStore, annotationStoreDirectory } from "./annotation-store";
import { BunProxyLive } from "./bun-proxy";
import { ProxyService } from "./proxy-service";
import { queueEndpoint } from "./queue-socket";

// lib.dom masks Bun's client options overload.
const ClientSocket = WebSocket as unknown as {
  new (url: string, options: WebSocketOptions): WebSocket;
};
test("real queue socket and screenshots require token/origin, echo IDs, notify and release on close", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/queue-socket-"));
  const token = "queue-test-token-".padEnd(32, "x");
  let socket: WebSocket | undefined,
    origin = "";
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const endpoint = yield* queueEndpoint;
          const proxy = yield* ProxyService;
          const store = yield* AnnotationStore;
          const agents = yield* AgentStore;
          const handle = yield* proxy.start({
            upstream: "http://127.0.0.1:1",
            inspectorScript: "/* inspector */",
            queue: endpoint,
            token,
          });
          origin = handle.origin;
          yield* Effect.tryPromise(async () => {
            expect((await fetch(`${origin}/__frames/queue`)).status).toBe(401);
            expect(
              (
                await fetch(`${origin}/__frames/queue`, {
                  headers: {
                    "x-frames-token": token,
                    origin: "http://foreign.test",
                    upgrade: "websocket",
                  },
                })
              ).status,
            ).toBe(403);
            socket = new ClientSocket(
              `${origin.replace("http", "ws")}/__frames/queue`,
              { headers: { "x-frames-token": token, origin } },
            );
            await new Promise<void>((done, fail) => {
              socket?.addEventListener("open", () => done(), { once: true });
              socket?.addEventListener(
                "error",
                () => fail(new Error("Queue socket failed")),
                { once: true },
              );
            });
          });
          const waiting = new Map<string, (value: QueueResponse) => void>();
          const timers = new Set<ReturnType<typeof setTimeout>>();
          let changed = 0;
          if (!socket) throw new Error("Missing socket");
          socket.onmessage = (event) => {
            const value = decodeQueueResponse(JSON.parse(String(event.data)));
            if (value.tag === "queue/changed") changed++;
            else if (value.requestId) {
              waiting.get(value.requestId)?.(value);
              waiting.delete(value.requestId);
            }
          };
          let count = 0;
          const request = (tag: string, fields: Record<string, unknown> = {}) =>
            new Promise<QueueResponse>((done, fail) => {
              const requestId = `q_1_${count++}`;
              const timer = setTimeout(() => {
                timers.delete(timer);
                fail(new Error("Queue response timeout"));
              }, 3000);
              timers.add(timer);
              waiting.set(requestId, (value) => {
                clearTimeout(timer);
                timers.delete(timer);
                done(value);
              });
              socket?.send(JSON.stringify({ tag, requestId, ...fields }));
            });
          try {
            const first = yield* Effect.promise(() => request("queue/list"));
            expect(first).toMatchObject({
              tag: "queue/snapshot",
              annotations: [],
            });
            const draft = sampleDraft();
            yield* store.create(draft, parsePng(pngData));
            const list = yield* Effect.promise(() => request("queue/list"));
            expect(list.tag).toBe("queue/snapshot");
            if (list.tag === "queue/snapshot")
              expect(list.annotations.map((item) => item.id)).toEqual([
                draft.id,
              ]);
            expect(changed).toBe(1);
            const edited = yield* Effect.promise(() =>
              request("annotation/edit", {
                id: draft.id,
                comment: "Updated live",
              }),
            );
            expect(edited.tag).toBe("queue/snapshot");
            if (edited.tag === "queue/snapshot")
              expect(edited.annotations[0].comment).toBe("Updated live");
            const malformed = yield* Effect.promise(() =>
              request("annotation/edit", { id: draft.id, comment: " " }),
            );
            expect(malformed.tag).toBe("queue/error");
            yield* Effect.tryPromise(async () => {
              const path = `${origin}/__frames/shots/${draft.id}.png`;
              expect((await fetch(path)).status).toBe(401);
              const response = await fetch(path, {
                headers: { "x-frames-token": token },
              });
              expect(response.headers.get("content-type")).toBe("image/png");
              expect(new Uint8Array(await response.arrayBuffer())).toEqual(
                parsePng(pngData),
              );
            });
            expect(
              (yield* Effect.promise(() =>
                request("annotation/resolve", { id: draft.id }),
              )).tag,
            ).toBe("queue/error");
            yield* Effect.tryPromise(async () => {
              const url = `${origin}/__frames/status`;
              const headers = {
                "x-frames-token": token,
                "content-type": "application/json",
              };
              expect(
                (await fetch(url, { method: "POST", body: "{}" })).status,
              ).toBe(401);
              expect(
                (
                  await fetch(url, {
                    method: "POST",
                    headers: { ...headers, origin: "http://foreign.test" },
                    body: JSON.stringify({ ids: [draft.id] }),
                  })
                ).status,
              ).toBe(403);
              expect(
                (
                  await fetch(url, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ ids: ["../bad"] }),
                  })
                ).status,
              ).toBe(400);
              expect(
                (
                  await fetch(url, {
                    method: "POST",
                    headers,
                    body: " ".repeat(65537),
                  })
                ).status,
              ).toBe(413);
              expect(
                (
                  await fetch(url, {
                    method: "POST",
                    headers,
                    body: JSON.stringify({ ids: [draft.id] }),
                  })
                ).status,
              ).toBe(204);
            });
            expect((yield* store.get(draft.id))?.status).toBe("sent");
            yield* agents.execute({ tag: "Apply", id: draft.id });
            const resolved = yield* Effect.promise(() =>
              request("annotation/resolve", { id: draft.id }),
            );
            expect(resolved).toMatchObject({
              tag: "queue/snapshot",
              annotations: [],
              history: [{ id: draft.id, status: "resolved" }],
            });
          } finally {
            for (const timer of timers) clearTimeout(timer);
          }
        }),
      ).pipe(
        Effect.provide(BunProxyLive),
        Effect.provide(annotationStoreDirectory(project)),
      ),
    );
    await expect(fetch(origin)).rejects.toThrow();
  } finally {
    socket?.close();
  }
});
