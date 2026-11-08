import { QueueRequestId } from "@frames/protocol/schema";
import type { QueueRequest, QueueResponse } from "@frames/protocol/types";
import { Effect, Schema } from "effect";
import { parseQueueRequest, queueInput } from "./queue-boundary";
import { QueueStore } from "./queue-store";
export interface QueueConnection {
  readonly receive: (message: string | Uint8Array) => Promise<void>;
  readonly dispose: () => Promise<void>;
}
export interface QueueEndpoint {
  readonly connect: (send: (message: string) => void) => QueueConnection;
  readonly shot: (request: Request, id: string) => Promise<Response>;
}
export const queueEndpoint = Effect.gen(function* () {
  const store = yield* QueueStore;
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
                store.execute(queueInput(request)).pipe(
                  Effect.map(
                    (annotations): QueueResponse => ({
                      tag: "queue/snapshot",
                      requestId: request.requestId,
                      annotations,
                    }),
                  ),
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
