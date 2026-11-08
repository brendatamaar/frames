import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";

const root = process.cwd();
await mkdir(".frames/dist", { recursive: true });
const project = await mkdtemp(resolve(".frames/dist/existing-vite-"));
await cp("examples/react-app/src", resolve(project, "src"), {
  recursive: true,
});
await cp("examples/react-app/index.html", resolve(project, "index.html"));
await cp("examples/react-app/package.json", resolve(project, "package.json"));
await symlink(
  resolve("examples/react-app/node_modules"),
  resolve(project, "node_modules"),
  process.platform === "win32" ? "junction" : "dir",
);
const config = resolve(project, "vite.config.mjs");
await writeFile(
  config,
  'import react from "@vitejs/plugin-react";export default {plugins:[react()]};',
);
let vite, child;
try {
  const started = performance.now();
  execFileSync("bun", ["run", "build"], { cwd: root, stdio: "pipe" });
  execFileSync("bun", ["scripts/compile.mjs"], { cwd: root, stdio: "pipe" });
  const plugin = resolve("packages/vite-plugin/dist/index.js").replaceAll(
    "\\",
    "/",
  );
  await writeFile(
    config,
    `import frames from ${JSON.stringify(plugin)};import react from "@vitejs/plugin-react";export default {plugins:[frames(),react()]};`,
  );
  await writeFile(resolve(project, ".gitignore"), ".frames/\nnode_modules/\n");
  vite = await createServer({
    root: project,
    configFile: config,
    server: { host: "127.0.0.1", port: 0 },
    logLevel: "error",
  });
  await vite.listen();
  const address = vite.httpServer.address();
  assert(address && typeof address !== "string");
  const binary = resolve(
    `.frames/dist/bin/frames${process.platform === "win32" ? ".exe" : ""}`,
  );
  child = spawn(binary, ["proxy", `http://127.0.0.1:${address.port}`], {
    cwd: project,
    env: { ...process.env, NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const origin = await new Promise((done, fail) => {
    let output = "";
    const timer = setTimeout(
      () => fail(new Error(`Startup timeout: ${output}`)),
      15000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`Exit ${code}: ${output}`));
    });
    child.stderr.on("data", (bytes) => {
      output += bytes.toString();
    });
    child.stdout.on("data", (bytes) => {
      output += bytes.toString();
      const url = output
        .split(/\r?\n/)
        .find((line) => /^http:\/\/127\.0\.0\.1:\d+$/.test(line));
      if (url) {
        clearTimeout(timer);
        done(url);
      }
    });
  });
  assert.equal((await fetch(`${origin}/__frames/canvas/`)).status, 200);
  assert(
    (await (await fetch(origin)).text()).includes("/__frames/inspector.js"),
  );
  const transformed = await (await fetch(`${origin}/src/main.tsx`)).text();
  assert(transformed.includes("data-frames-file"));
  assert(transformed.includes("src/main.tsx"));
  const elapsedSeconds = Math.round((performance.now() - started) / 10) / 100;
  assert(
    elapsedSeconds < 300,
    `Setup exceeded five minutes: ${elapsedSeconds}s`,
  );
  const result = {
    date: new Date().toISOString(),
    fixture:
      "existing React + Vite project with installed dependencies and no Frames plugin",
    framesDependenciesAlreadyInstalled: true,
    networkDownloadsIncluded: false,
    includes: [
      "Frames package build",
      "standalone compile",
      "Vite plugin configuration",
      "ignore entry",
      "app and daemon startup",
      "canvas and inspector checks",
      "source stamp verification",
    ],
    elapsedSeconds,
    budgetSeconds: 300,
    outcome: "pass",
  };
  await writeFile(
    ".frames/dist/m2-setup-results.json",
    JSON.stringify(result, null, 2),
  );
  console.log(
    `Existing Vite setup passed in ${elapsedSeconds}s (300s budget; installed dependencies)`,
  );
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await exited;
  }
  await vite?.close();
}
