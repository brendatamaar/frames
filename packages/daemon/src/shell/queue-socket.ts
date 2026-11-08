import { QueueRequestId, SentBatch } from "@frames/protocol/schema";
import type { QueueRequest, QueueResponse } from "@frames/protocol/types";
import { Effect, Schema } from "effect";
import { parseQueueRequest, queueInput } from "./queue-boundary";
import { QueueStore } from "./queue-store";
import { StatusStore } from "./status-store";
export interface QueueConnection {
  readonly receive: (message: string | Uint8Array) => Promise<void>;
  readonly dispose: () => Promise<void>;
}
export interface QueueEndpoint {
  readonly connect: (send: (message: string) => void) => QueueConnection;
  readonly sent: (request: Request) => Promise<Response>;
  readonly shot: (request: Request, id: string) => Promise<Response>;
}
export const queueEndpoint = Effect.gen(function* () {
  const store = yield* QueueStore;
  const statuses = yield* StatusStore;
  return {
    connect: (send: (message: string) => void): QueueConnection => {
      const controller = new AbortController();
      let closed = false;
      let jobs = Promise.resolve();
      const reply = (value: QueueResponse) => {
        if (!closed) send(JSON.stringify(value));
      };
      const watching = Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            yield* store.watch(() => reply({ tag: "queue/changed" }));
            yield* Effect.never;
          }),
        ),
        { signal: controller.signal },
      ).catch((error: unknown) => {
        if (!controller.signal.aborted) throw error;
      });
      return {
        receive: (message) => {
          jobs = jobs
            .then(async () => {
              if (closed) return;
              let requestId: QueueRequest["requestId"] | undefined;
              let request: QueueRequest;
              try {
                if (
                  typeof message !== "string" ||
                  message.length > 1024 * 1024 ||
                  new TextEncoder().encode(message).byteLength > 1024 * 1024
                )
                  throw new Error("Invalid queue frame");
                const raw: unknown = JSON.parse(message);
                if (raw && typeof raw === "object" && "requestId" in raw)
                  requestId = Schema.decodeUnknownSync(QueueRequestId)(
                    raw.requestId,
                  );
                request = parseQueueRequest(raw);
              } catch {
                reply({
                  tag: "queue/error",
                  requestId,
                  message: "Invalid queue request",
                });
                return;
              }
              const result = await Effect.runPromise(
                Effect.gen(function* () {
                  if (request.tag === "annotation/resolve")
                    yield* statuses.change({ tag: "Resolve", id: request.id });
                  const annotations = yield* store.execute(
                    request.tag === "annotation/resolve"
                      ? { tag: "Refresh" }
                      : queueInput(request),
                  );
                  return {
                    tag: "queue/snapshot" as const,
                    requestId: request.requestId,
                    annotations,
                    history: yield* statuses.history,
                  };
                }).pipe(
                  Effect.catchTag("StoreError", (error) =>
                    Effect.succeed<QueueResponse>({
                      tag: "queue/error",
                      requestId: request.requestId,
                      message: error.reason,
                    }),
                  ),
                ),
                { signal: controller.signal },
              );
              reply(result);
            })
            .catch((error: unknown) => {
              if (!controller.signal.aborted) throw error;
            });
          return jobs;
        },
        dispose: async () => {
          closed = true;
          controller.abort();
          await Promise.all([watching, jobs]);
        },
      };
    },
    sent: async (request: Request) => {
      if (request.method !== "POST")
        return new Response("Method not allowed", {
          status: 405,
          headers: { allow: "POST" },
        });
      const origin = request.headers.get("origin");
      if (origin !== null && origin !== new URL(request.url).origin)
        return new Response("Forbidden origin", { status: 403 });
      if (
        request.headers.get("content-type")?.split(";", 1)[0] !==
        "application/json"
      )
        return new Response("Expected JSON", { status: 415 });
      let ids: typeof SentBatch.Type.ids;
      try {
        const reader = request.body?.getReader();
        if (!reader) throw new Error("Missing body");
        let size = 0,
          body = "";
        const decoder = new TextDecoder();
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > 65536) {
              await reader.cancel();
              return new Response("Request too large", { status: 413 });
            }
            body += decoder.decode(chunk.value, { stream: true });
          }
          body += decoder.decode();
        } finally {
          reader.releaseLock();
        }
        ids = Schema.decodeUnknownSync(SentBatch, {
          onExcessProperty: "error",
        })(JSON.parse(body)).ids;
      } catch {
        return new Response("Invalid sent batch", { status: 400 });
      }
      return Effect.runPromise(
        statuses.change({ tag: "Sent", ids }).pipe(
          Effect.map(() => new Response(null, { status: 204 })),
          Effect.catchTag("StoreError", (error) =>
            Effect.succeed(
              new Response(error.reason, {
                status: error.conflict ? 409 : 500,
              }),
            ),
          ),
        ),
        { signal: request.signal },
      ).catch((error: unknown) => {
        if (request.signal.aborted)
          return new Response("Request cancelled", { status: 499 });
        throw error;
      });
    },
    shot: async (request: Request, id: string) => {
      if (request.method !== "GET" && request.method !== "HEAD")
        return new Response("Method not allowed", {
          status: 405,
          headers: { allow: "GET, HEAD" },
        });
      return Effect.runPromise(
        store.shot(id).pipe(
          Effect.map((png) =>
            png
              ? new Response(request.method === "HEAD" ? null : png, {
                  headers: {
                    "content-type": "image/png",
                    "cache-control": "no-store",
                    "x-content-type-options": "nosniff",
                  },
                })
              : new Response("Not found", { status: 404 }),
          ),
          Effect.catchTag("StoreError", (error) =>
            Effect.succeed(new Response(error.reason, { status: 500 })),
          ),
        ),
        { signal: request.signal },
      ).catch((error: unknown) => {
        if (request.signal.aborted)
          return new Response("Request cancelled", { status: 499 });
        throw error;
      });
    },
  } satisfies QueueEndpoint;
});
