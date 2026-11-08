import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Context, Effect, Layer, type Scope } from "effect";
import type { Origin } from "../core/proxy-policy";
import { AgentGateway } from "./agent-gateway";
import { CliRuntime } from "./cli-runtime";
import { McpTransportError } from "./mcp-http";
import { makeMcpServer, type ToolHandler } from "./mcp-tools";
export class StdioMcp extends Context.Service<
  StdioMcp,
  {
    readonly serve: (
      call: ToolHandler,
    ) => Effect.Effect<
      { readonly closed: Effect.Effect<void> },
      McpTransportError,
      Scope.Scope
    >;
  }
>()("frames/StdioMcp") {}
export const StdioMcpLive = Layer.succeed(StdioMcp, {
  serve: (call) =>
    Effect.gen(function* () {
      const handle = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const server = makeMcpServer(call);
          let ended: () => void = () => {};
          const closed = new Promise<void>((resolve) => {
            ended = resolve;
          });
          server.onclose = ended;
          process.stdin.once("end", ended);
          process.stdin.once("close", ended);
          return { server, closed, ended };
        }),
        (handle) =>
          Effect.promise(async () => {
            process.stdin.off("end", handle.ended);
            process.stdin.off("close", handle.ended);
            await handle.server.close();
          }),
      );
      yield* Effect.tryPromise({
        try: () => handle.server.connect(new StdioServerTransport()),
        catch: () =>
          new McpTransportError({
            reason: "Could not initialize stdio MCP transport",
          }),
      });
      return { closed: Effect.promise(() => handle.closed) };
    }),
});
export const runMcpCommand = (origin: Origin, token?: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const gateway = yield* AgentGateway,
        runtime = yield* CliRuntime,
        stdio = yield* StdioMcp;
      const watcher = yield* runtime.watchStop;
      const connection = yield* gateway.connect(origin, token);
      const server = yield* stdio.serve(connection.call);
      yield* Effect.raceFirst(watcher.stopped, server.closed);
      return 0;
    }),
  );
