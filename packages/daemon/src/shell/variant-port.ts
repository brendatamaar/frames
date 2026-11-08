import { createServer } from "node:net";
import { Context, Data, Effect, Layer } from "effect";
export class VariantPortError extends Data.TaggedError("VariantPortError")<{
  readonly reason: string;
}> {}
export class VariantPort extends Context.Service<
  VariantPort,
  { readonly allocate: Effect.Effect<number, VariantPortError> }
>()("frames/VariantPort") {}
export const VariantPortLive = Layer.succeed(VariantPort, {
  allocate: Effect.tryPromise({
    try: () =>
      new Promise<number>((done, fail) => {
        const server = createServer();
        server.once("error", fail);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          server.close((error) => {
            if (error) fail(error);
            else if (!address || typeof address === "string")
              fail(new Error("Missing port"));
            else done(address.port);
          });
        });
      }),
    catch: () =>
      new VariantPortError({ reason: "Could not allocate a variant port" }),
  }),
});
