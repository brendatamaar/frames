import { Context, Data, Effect, Layer } from "effect";
export class VariantReadyError extends Data.TaggedError("VariantReadyError")<{
  readonly reason: string;
}> {}
export class VariantReadiness extends Context.Service<
  VariantReadiness,
  { readonly wait: (origin: string) => Effect.Effect<void, VariantReadyError> }
>()("frames/VariantReadiness") {}
export const VariantReadinessLive = Layer.succeed(VariantReadiness, {
  wait: (origin) =>
    Effect.tryPromise({
      try: async (signal) => {
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          signal.throwIfAborted();
          try {
            const response = await fetch(origin, {
              redirect: "manual",
              signal: AbortSignal.any([signal, AbortSignal.timeout(500)]),
            });
            await response.body?.cancel();
            if (response.status < 500) return;
          } catch (error) {
            if (signal.aborted) throw error;
          }
          await new Promise<void>((done) => setTimeout(done, 100));
        }
        throw new Error("Dev server did not become ready");
      },
      catch: () =>
        new VariantReadyError({
          reason:
            "Variant dev server did not become ready within 10 seconds; use {port} in its command",
        }),
    }),
});
