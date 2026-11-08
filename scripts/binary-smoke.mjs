import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";

const binary = resolve(
  `.frames/dist/bin/frames${process.platform === "win32" ? ".exe" : ""}`,
);
await mkdir(".frames/dist", { recursive: true });
const project = await mkdtemp(resolve(".frames/dist/binary-smoke-"));
const upstream = createServer((_request, response) => {
  response.setHeader("content-type", "text/html");
  response.end(
    '<!doctype html><style>body{margin:0}button{width:48px;height:21px}</style><button id="target">Hello</button>',
  );
});
await new Promise((done) => upstream.listen(0, "127.0.0.1", done));
const address = upstream.address();
assert(address && typeof address !== "string");
const child = spawn(binary, ["proxy", `http://127.0.0.1:${address.port}`], {
  cwd: project,
  env: { ...process.env, NODE_ENV: "development" },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
try {
  const origin = await new Promise((done, fail) => {
    const timer = setTimeout(
      () => fail(new Error(`Binary startup timeout: ${output}`)),
      15000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`Binary exited ${code}: ${output}`));
    });
    child.stderr.on("data", (data) => {
      output += data.toString();
    });
    child.stdout.on("data", (data) => {
      output += data.toString();
      const url = output
        .split(/\r?\n/)
        .find((line) => /^http:\/\/127\.0\.0\.1:\d+$/.test(line));
      if (url) {
        clearTimeout(timer);
        done(url);
      }
    });
  });
  const canvas = await fetch(`${origin}/__frames/canvas/`);
  assert.equal(canvas.status, 200);
  const html = await canvas.text();
  const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(
    (match) => match[1],
  );
  assert(assets.length >= 2);
  for (const path of [
    ...assets,
    "/__frames/canvas/capture.js",
    "/__frames/inspector.js",
  ]) {
    const response = await fetch(new URL(path, origin));
    assert.equal(response.status, 200, path);
    assert((await response.arrayBuffer()).byteLength > 0);
  }
  assert(
    (await (await fetch(origin)).text()).includes("/__frames/inspector.js"),
  );
  const png =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
  const id = `ann_${"a".repeat(32)}`;
  const draft = {
    version: 1,
    id,
    comment: "Compiled context",
    route: "/",
    viewport: { width: 390, height: 900 },
    target: {
      selector: "#target",
      html: '<button id="target">Hello</button>',
      styles: {},
      box: { x: 0, y: 0, w: 48, h: 21 },
    },
    createdAt: "2026-11-09T00:00:00.000Z",
    screenshotData: png,
  };
  const saved = await fetch(`${origin}/__frames/annotations`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(draft),
  });
  assert.equal(saved.status, 201, await saved.text());
  const mcp = await fetch(`${origin}/__frames/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-03-26",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_annotation", arguments: { id } },
    }),
  });
  const result = await mcp.json();
  assert.equal(mcp.status, 200);
  assert.equal(result.result.structuredContent.annotation.id, id);
  assert(result.result.content.some((item) => item.type === "image"));
  assert.equal(
    JSON.parse(
      await readFile(
        resolve(project, ".frames/annotations", `${id}.json`),
        "utf8",
      ),
    ).comment,
    draft.comment,
  );
  if (process.env.FRAMES_BROWSER) {
    const { screenshotData: _image, ...native } = draft;
    native.id = `ann_${"b".repeat(32)}`;
    if (process.env.FRAMES_NATIVE_SMOKE === "1") {
      const response = await fetch(`${origin}/__frames/annotations`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(native),
      });
      assert.equal(response.status, 201, await response.text());
    }
  }
  console.log(
    "Compiled binary smoke passed: embedded assets, injection, annotation JSON/PNG and MCP context (native capture when FRAMES_NATIVE_SMOKE=1)",
  );
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((done) => child.once("exit", done));
    child.kill("SIGTERM");
    await exited;
  }
  await new Promise((done, fail) =>
    upstream.close((error) => (error ? fail(error) : done())),
  );
}
