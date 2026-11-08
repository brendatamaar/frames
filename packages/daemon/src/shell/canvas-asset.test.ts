import { expect, test } from "bun:test";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Effect, Layer } from "effect";
import {
  CanvasAssetError,
  CanvasAssetService,
  canvasAssetDirectory,
} from "./canvas-asset";

for (const outcome of [
  "success",
  "missing index",
  "empty",
  "symlink",
] as const) {
  for (const adapter of ["file", "Layer fake"] as const)
    test(`canvas asset contract ${adapter}: ${outcome}`, async () => {
      await mkdir(".frames/dist", { recursive: true });
      const directory = await mkdtemp(resolve(".frames/dist/canvas-assets-"));
      if (outcome !== "missing index")
        await writeFile(
          `${directory}/index.html`,
          outcome === "empty" ? "" : "<!doctype html>canvas",
        );
      await writeFile(`${directory}/app.js`, "/* app */");
      if (outcome === "symlink")
        await symlink(`${directory}/app.js`, `${directory}/linked.js`);
      const layer =
        adapter === "file"
          ? canvasAssetDirectory(pathToFileURL(`${directory}/`))
          : Layer.succeed(CanvasAssetService, {
              load:
                outcome === "success"
                  ? Effect.succeed(
                      new Map([
                        [
                          "/__frames/canvas/",
                          {
                            bytes: new TextEncoder().encode(
                              "<!doctype html>canvas",
                            ),
                            contentType: "text/html; charset=utf-8",
                          },
                        ],
                      ]),
                    )
                  : Effect.fail(
                      new CanvasAssetError({ reason: "Invalid build" }),
                    ),
            });
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const assets = yield* CanvasAssetService;
          return yield* assets.load;
        }).pipe(Effect.provide(layer), Effect.result),
      );
      if (outcome === "success") {
        expect(result._tag).toBe("Success");
        if (result._tag === "Success") {
          expect(
            new TextDecoder().decode(
              result.success.get("/__frames/canvas/")?.bytes,
            ),
          ).toContain("canvas");
          expect(result.success.has("/__frames/canvas/../outside")).toBe(false);
        }
      } else {
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure")
          expect(result.failure._tag).toBe("CanvasAssetError");
      }
    });
}

test("real canvas asset route requires authentication, serves exact files and never proxies misses", async () => {
  const { BunProxyLive } = await import("./bun-proxy");
  const { ProxyService } = await import("./proxy-service");
  let forwarded = 0;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      forwarded++;
      return new Response("app");
    },
  });
  const token = "canvas-test-token-".padEnd(32, "x");
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const proxy = yield* ProxyService;
          const handle = yield* proxy.start({
            upstream: upstream.url.origin,
            token,
            inspectorScript: "/* inspector */",
            canvasAssets: new Map([
              [
                "/__frames/canvas/",
                {
                  bytes: new TextEncoder().encode("<!doctype html>canvas"),
                  contentType: "text/html; charset=utf-8",
                },
              ],
            ]),
          });
          yield* Effect.tryPromise(async () => {
            const url = `${handle.origin}/__frames/canvas/`;
            expect((await fetch(url)).status).toBe(401);
            const headers = { "x-frames-token": token };
            const response = await fetch(url, { headers });
            expect(await response.text()).toBe("<!doctype html>canvas");
            expect(response.headers.get("content-type")).toContain("text/html");
            expect(response.headers.get("x-content-type-options")).toBe(
              "nosniff",
            );
            expect((await fetch(url, { method: "POST", headers })).status).toBe(
              405,
            );
            expect(
              await (await fetch(url, { method: "HEAD", headers })).text(),
            ).toBe("");
            expect((await fetch(`${url}missing.js`, { headers })).status).toBe(
              404,
            );
            expect((await fetch(`${url}../private`, { headers })).status).toBe(
              404,
            );
            expect(forwarded).toBe(0);
          });
        }),
      ).pipe(Effect.provide(BunProxyLive)),
    );
  } finally {
    upstream.stop(true);
  }
});
