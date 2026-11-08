#!/usr/bin/env bun
import { Effect, Layer } from "effect";
import { version } from "../package.json";
import { AgentGatewayLive } from "./shell/agent-gateway";
import { AgentProcessLive } from "./shell/agent-process";
import { annotationHandler } from "./shell/annotation-api";
import { annotationStoreDirectory } from "./shell/annotation-store";
import { browserCaptureLayer } from "./shell/browser-capture";
import { BunProxyLive } from "./shell/bun-proxy";
import { CanvasAssetLive, CanvasAssetService } from "./shell/canvas-asset";
import { CliInputError, parseCli } from "./shell/cli-boundary";
import { CliRuntime, CliRuntimeLive } from "./shell/cli-runtime";
import { deliveryArtifactDirectory } from "./shell/delivery-artifacts";
import { InspectorAssetLive } from "./shell/inspector-asset";
import { mcpHttpHandler } from "./shell/mcp-http";
import { runMcpCommand, StdioMcpLive } from "./shell/mcp-stdio";
import { AgentMetadataLive } from "./shell/mcp-tools";
import { runProxyCommand } from "./shell/proxy-command";
import { queueEndpoint } from "./shell/queue-socket";
import { runSendCommand } from "./shell/send-command";

const program = Effect.gen(function* () {
  const command = yield* Effect.try({
    try: () =>
      parseCli(
        process.argv.slice(2),
        process.env.NODE_ENV,
        process.env.FRAMES_TOKEN,
      ),
    catch: (error) =>
      error instanceof CliInputError
        ? error
        : new CliInputError({ reason: "Invalid command" }),
  });
  if (command.tag === "mcp")
    return yield* runMcpCommand(command.daemon, command.token);
  if (command.tag === "send")
    return yield* runSendCommand(command.daemon, command.mode, command.token);
  if (command.tag === "proxy") {
    const assets = yield* CanvasAssetService;
    const canvasAssets = yield* assets.load;
    const annotations = yield* annotationHandler;
    const queue = yield* queueEndpoint;
    const mcp = yield* mcpHttpHandler;
    return yield* runProxyCommand(
      command.upstream,
      command.connection,
      canvasAssets,
      annotations,
      queue,
      mcp,
    );
  }
  const runtime = yield* CliRuntime;
  yield* runtime.out(`frames ${version}`);
  return 0;
}).pipe(
  Effect.catchTag("GatewayError", (error) =>
    Effect.gen(function* () {
      const runtime = yield* CliRuntime;
      yield* runtime.error(error.reason);
      return 1;
    }),
  ),
  Effect.catchTag("McpTransportError", (error) =>
    Effect.gen(function* () {
      const runtime = yield* CliRuntime;
      yield* runtime.error(error.reason);
      return 1;
    }),
  ),
  Effect.catchTag("CanvasAssetError", (error) =>
    Effect.gen(function* () {
      const runtime = yield* CliRuntime;
      yield* runtime.error(error.reason);
      return 1;
    }),
  ),
  Effect.catchTag("CliInputError", (error) =>
    Effect.gen(function* () {
      const runtime = yield* CliRuntime;
      yield* runtime.error(error.reason);
      return 1;
    }),
  ),
  Effect.provide(
    Layer.mergeAll(
      BunProxyLive,
      InspectorAssetLive,
      CanvasAssetLive,
      CliRuntimeLive,
      AgentGatewayLive,
      AgentProcessLive,
      AgentMetadataLive,
      StdioMcpLive,
      deliveryArtifactDirectory(process.cwd()),
      annotationStoreDirectory(process.cwd()),
      browserCaptureLayer(process.env.FRAMES_BROWSER),
    ),
  ),
);
Effect.runPromise(program)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
