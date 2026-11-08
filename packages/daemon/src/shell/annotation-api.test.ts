import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Effect, Layer } from "effect";
import { annotationHandler } from "./annotation-api";
import { parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import { annotationStoreDirectory } from "./annotation-store";
import { BrowserCaptureService, CaptureError } from "./browser-capture";
import { BunProxyLive } from "./bun-proxy";
import { ProxyService } from "./proxy-service";

test("real annotation API validates origin/input/PNG before atomic persistence and idempotent retry", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/api-annotations-"));
  let fallbackCalls = 0;
  const browser = Layer.succeed(BrowserCaptureService, {
    capture: () => {
      fallbackCalls++;
      return Effect.succeed(parsePng(pngData));
    },
  });
  let origin = "";
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const handler = yield* annotationHandler;
        const proxy = yield* ProxyService;
        const handle = yield* proxy.start({
          upstream: "http://127.0.0.1:1",
          inspectorScript: "/* inspector */",
          annotationHandler: handler,
        });
        origin = handle.origin;
        yield* Effect.tryPromise(async () => {
          const submit = (data: unknown, requestedOrigin = origin) =>
            fetch(`${origin}/__frames/annotations`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: requestedOrigin,
              },
              body: JSON.stringify(data),
            });
          const draft = sampleDraft();
          expect((await submit(draft, "http://foreign.test")).status).toBe(403);
          expect((await submit({ ...draft, id: "../escape" })).status).toBe(
            400,
          );
          expect(
            (await submit({ ...draft, screenshotData: "not PNG" })).status,
          ).toBe(400);
          expect(fallbackCalls).toBe(0);
          const first = await submit(draft);
          expect(first.status).toBe(201);
          expect(await first.json()).toEqual({ id: draft.id });
          expect((await submit(draft)).status).toBe(201);
          expect(
            (await submit({ ...draft, comment: "conflicting" })).status,
          ).toBe(409);
          const saved = JSON.parse(
            await readFile(
              `${project}/.frames/annotations/${draft.id}.json`,
              "utf8",
            ),
          );
          expect(saved.status).toBe("pending");
          expect(saved.target.source).toBeUndefined();
          expect(saved.screenshot).toBe(`.frames/shots/${draft.id}.png`);
          const { screenshotData: _, ...fallback } = {
            ...draft,
            id: `ann_${"b".repeat(32)}`,
          };
          expect((await submit(fallback)).status).toBe(201);
          expect(fallbackCalls).toBe(1);
          expect((await submit(fallback)).status).toBe(200);
          expect(fallbackCalls).toBe(1);
          expect((await fetch(`${origin}/__frames/annotations`)).status).toBe(
            405,
          );
        });
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(
          BunProxyLive,
          browser,
          annotationStoreDirectory(project),
        ),
      ),
    ),
  );
  await expect(fetch(origin)).rejects.toThrow();
});
test("fallback failure is visible and does not silently save an image-less annotation", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/api-capture-fault-"));
  const browser = Layer.succeed(BrowserCaptureService, {
    capture: () =>
      Effect.fail(new CaptureError({ reason: "Browser unavailable" })),
  });
  const handler = await Effect.runPromise(
    annotationHandler.pipe(
      Effect.provide(
        Layer.mergeAll(browser, annotationStoreDirectory(project)),
      ),
    ),
  );
  const { screenshotData: _, ...draft } = sampleDraft();
  const response = await handler(
    new Request("http://127.0.0.1/__frames/annotations", {
      method: "POST",
      headers: {
        origin: "http://127.0.0.1",
        "content-type": "application/json",
      },
      body: JSON.stringify(draft),
    }),
    "http://127.0.0.1",
  );
  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({ error: "Browser unavailable" });
  await expect(
    readFile(`${project}/.frames/annotations/${draft.id}.json`),
  ).rejects.toThrow();
});
