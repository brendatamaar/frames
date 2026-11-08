import { Context, Data, Effect, Layer } from "effect";
export class CompileError extends Data.TaggedError("CompileError")<{
  readonly reason: string;
  readonly cause: unknown;
}> {}
export class StandaloneCompiler extends Context.Service<
  StandaloneCompiler,
  {
    readonly compile: (
      options: Parameters<typeof Bun.build>[0],
    ) => Effect.Effect<void, CompileError>;
  }
>()("frames/StandaloneCompiler") {}
export const StandaloneCompilerLive = Layer.succeed(StandaloneCompiler, {
  compile: (options) =>
    Effect.tryPromise({
      try: async () => {
        const result = await Bun.build(options);
        if (!result.success)
          throw new AggregateError(result.logs, "Frames compilation failed");
      },
      catch: (cause) =>
        new CompileError({
          reason: "Could not compile standalone Frames",
          cause,
        }),
    }),
});
