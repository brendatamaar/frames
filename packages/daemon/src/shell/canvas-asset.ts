import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Context, Data, Effect, Layer } from "effect";
import { embeddedAssets } from "./embedded-assets";
export interface CanvasAsset {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly contentType: string;
}
export type CanvasAssets = ReadonlyMap<string, CanvasAsset>;
export class CanvasAssetError extends Data.TaggedError("CanvasAssetError")<{
  readonly reason: string;
}> {}
export class CanvasAssetService extends Context.Service<
  CanvasAssetService,
  { readonly load: Effect.Effect<CanvasAssets, CanvasAssetError> }
>()("frames/CanvasAssetService") {}
const mime: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
};
export const canvasAssetDirectory = (directory: URL) =>
  Layer.succeed(CanvasAssetService, {
    load: Effect.tryPromise({
      try: async (signal) => {
        const assets = new Map<string, CanvasAsset>();
        const walk = async (root: URL | string, prefix: string) => {
          for (const entry of await readdir(root, { withFileTypes: true })) {
            if (entry.isSymbolicLink())
              throw new Error("Symlinks are not canvas assets");
            const file =
              typeof root === "string"
                ? join(root, entry.name)
                : new URL(entry.name, root);
            if (entry.isDirectory()) {
              if (typeof file === "string")
                await walk(file, `${prefix}${entry.name}/`);
              else
                await walk(
                  new URL(`${entry.name}/`, root),
                  `${prefix}${entry.name}/`,
                );
            } else if (entry.isFile()) {
              const contentType = mime[entry.name.split(".").at(-1) ?? ""];
              if (!contentType)
                throw new Error("Unsupported canvas build asset");
              const bytes = new Uint8Array(await readFile(file, { signal }));
              if (!bytes.length) throw new Error("Empty canvas asset");
              assets.set(`/__frames/canvas/${prefix}${entry.name}`, {
                bytes,
                contentType,
              });
            }
          }
        };
        await walk(directory, "");
        const index = assets.get("/__frames/canvas/index.html");
        if (!index) throw new Error("Missing canvas index");
        assets.set("/__frames/canvas/", index);
        return assets;
      },
      catch: () =>
        new CanvasAssetError({
          reason:
            "Canvas build is missing, unreadable or invalid; run bun run build",
        }),
    }),
  });
const directory = new URL(
  import.meta.url.endsWith("/cli.js")
    ? "../../canvas/dist/"
    : "../../../canvas/dist/",
  import.meta.url,
);
const embeddedCanvas = embeddedAssets?.canvas;
export const CanvasAssetLive = embeddedCanvas
  ? Layer.succeed(CanvasAssetService, {
      load: Effect.sync(
        () =>
          new Map(
            embeddedCanvas.map(([path, encoded, contentType]) => [
              path,
              {
                bytes: new Uint8Array(Buffer.from(encoded, "base64")),
                contentType,
              },
            ]),
          ),
      ),
    })
  : canvasAssetDirectory(directory);
