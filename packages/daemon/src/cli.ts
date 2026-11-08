#!/usr/bin/env bun
import { Effect, Layer } from "effect";
import { version } from "../package.json";
import { annotationHandler } from "./shell/annotation-api";
import { annotationStoreDirectory } from "./shell/annotation-store";
import { browserCaptureLayer } from "./shell/browser-capture";
import { BunProxyLive } from "./shell/bun-proxy";
import { CanvasAssetLive, CanvasAssetService } from "./shell/canvas-asset";
import { CliInputError, parseCli } from "./shell/cli-boundary";
import { CliRuntime, CliRuntimeLive } from "./shell/cli-runtime";
import { InspectorAssetLive } from "./shell/inspector-asset";
import { runProxyCommand } from "./shell/proxy-command";
import { queueEndpoint } from "./shell/queue-socket";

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
  if (command.tag === "proxy") {
    const assets = yield* CanvasAssetService;
    const canvasAssets = yield* assets.load;
    const annotations = yield* annotationHandler;
    const queue = yield* queueEndpoint;
    return yield* runProxyCommand(
      command.upstream,
      command.connection,
      canvasAssets,
      annotations,
      queue,
    );
  }
  const runtime = yield* CliRuntime;
  yield* runtime.out(`frames ${version}`);
  return 0;
}).pipe(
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
