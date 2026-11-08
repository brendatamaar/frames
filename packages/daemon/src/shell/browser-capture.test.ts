import { expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { sampleDraft } from "./annotation-fixture";
import {
  BrowserCaptureService,
  browserCaptureLayer,
  CaptureError,
} from "./browser-capture";

for (const [name, layer] of [
  ["live without executable", browserCaptureLayer(undefined)],
  [
    "Layer fake",
    Layer.succeed(BrowserCaptureService, {
      capture: () =>
        Effect.fail(new CaptureError({ reason: "Browser unavailable" })),
    }),
  ],
] as const) {
  test(`browser capture failure contract ${name} is tagged and explicit`, async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const browser = yield* BrowserCaptureService;
        return yield* browser.capture({
          origin: "http://127.0.0.1",
          draft: sampleDraft(),
          headers: {},
        });
      }).pipe(Effect.provide(layer), Effect.result),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure")
      expect(result.failure._tag).toBe("CaptureError");
  });
}
