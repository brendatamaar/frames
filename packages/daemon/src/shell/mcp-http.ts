import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Data, Effect } from "effect";
import { localToolHandler, makeMcpServer } from "./mcp-tools";
export class McpTransportError extends Data.TaggedError("McpTransportError")<{
  readonly reason: string;
}> {}
export type McpHttpHandler = (request: Request) => Promise<Response>;
export const mcpHttpHandler = Effect.gen(function* () {
  const call = yield* localToolHandler;
  return (request: Request) => {
    if (request.method !== "POST")
      return Promise.resolve(
        new Response("Method not allowed", {
          status: 405,
          headers: { allow: "POST" },
        }),
      );
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== new URL(request.url).origin)
      return Promise.resolve(new Response("Forbidden origin", { status: 403 }));
    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const server = yield* Effect.acquireRelease(
            Effect.sync(() => makeMcpServer(call)),
            (server) => Effect.promise(() => server.close()),
          );
          const transport = new WebStandardStreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
          });
          yield* Effect.tryPromise({
            try: () => server.connect(transport),
            catch: () =>
              new McpTransportError({
                reason: "Could not initialize MCP transport",
              }),
          });
          return yield* Effect.tryPromise({
            try: () => transport.handleRequest(request),
            catch: () =>
              new McpTransportError({ reason: "MCP request failed" }),
          });
        }),
      ).pipe(
        Effect.catchTag("McpTransportError", (error) =>
          Effect.succeed(
            Response.json(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32603, message: error.reason },
              },
              { status: 500 },
            ),
          ),
        ),
      ),
      { signal: request.signal },
    ).catch((error: unknown) => {
      if (request.signal.aborted)
        return new Response("Request cancelled", { status: 499 });
      throw error;
    });
  };
});
