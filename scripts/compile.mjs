import { mkdir, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Effect } from "effect";
import {
  StandaloneCompiler,
  StandaloneCompilerLive,
} from "../packages/daemon/src/shell/standalone-compiler.ts";

const canvas = [];
const mime = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
};
async function walk(directory, prefix = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Cannot embed symlinks");
    if (entry.isDirectory()) await walk(path, `${prefix}${entry.name}/`);
    else {
      const type = mime[entry.name.split(".").at(-1)];
      if (!type) throw new Error(`Unsupported embedded asset ${entry.name}`);
      canvas.push([
        `/__frames/canvas/${prefix}${entry.name}`,
        (await readFile(path)).toString("base64"),
        type,
      ]);
    }
  }
}
await walk(resolve("packages/canvas/dist"));
const index = canvas.find(([path]) => path === "/__frames/canvas/index.html");
if (!index) throw new Error("Build the canvas before compiling");
canvas.push(["/__frames/canvas/", index[1], index[2]]);
const inspector = await readFile(
  "packages/inspector/dist/inspector.js",
  "utf8",
);
await mkdir(".frames/dist/bin", { recursive: true });
await Effect.runPromise(
  Effect.gen(function* () {
    const compiler = yield* StandaloneCompiler;
    yield* compiler.compile({
      entrypoints: ["packages/daemon/src/cli.ts"],
      target: "bun",
      // Playwright's optional WebDriver BiDi mapper is not used by Chromium CDP capture.
      external: ["chromium-bidi/*"],
      minify: true,
      compile: {
        outfile: `.frames/dist/bin/frames${process.platform === "win32" ? ".exe" : ""}`,
      },
      define: { FRAMES_EMBEDDED_ASSETS: JSON.stringify({ inspector, canvas }) },
    });
  }).pipe(Effect.provide(StandaloneCompilerLive)),
);
console.log(
  "Compiled Frames with embedded canvas, inspector and capture assets",
);
