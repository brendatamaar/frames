import { type ChildProcess, spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

const resources: { server: ViteDevServer; child?: ChildProcess }[] = [];
const origins = new Map<string, string>();
test.beforeAll(async () => {
  for (const app of ["svelte"]) {
    const server = await createServer({
      root: resolve(`examples/${app}-app`),
      server: { host: "127.0.0.1", port: 0 },
      logLevel: "error",
    });
    const resource: (typeof resources)[number] = { server };
    resources.push(resource);
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture port");
    const child = spawn(
      "bun",
      [
        "run",
        "packages/daemon/dist/cli.js",
        "proxy",
        `http://127.0.0.1:${address.port}`,
      ],
      {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, NODE_ENV: "development" },
      },
    );
    resource.child = child;
    const origin = await new Promise<string>((done, fail) => {
      let output = "";
      const timer = setTimeout(
        () => fail(new Error(`Proxy timeout: ${output}`)),
        10000,
      );
      child.on("error", (error) => {
        clearTimeout(timer);
        fail(error);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`Proxy exited ${code}: ${output}`));
      });
      child.stdout?.on("data", (bytes) => {
        output += bytes.toString();
        const url = output
          .split(/\r?\n/)
          .find((line) => /^http:\/\/127\.0\.0\.1:\d+$/.test(line));
        if (url) {
          clearTimeout(timer);
          done(url);
        }
      });
      child.stderr?.on("data", (bytes) => {
        output += bytes.toString();
      });
    });
    origins.set(app, origin);
  }
});
test.afterAll(async () => {
  for (const { child, server } of resources.reverse()) {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((done) =>
        child.once("exit", () => done()),
      );
      child.kill("SIGTERM");
      await exited;
    }
    await server.close();
  }
});

test("Svelte proxy inspector resolves native elements, DOM fallback and source updates after HMR", async ({
  page,
}) => {
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400)
      failures.push(`${response.status()} ${new URL(response.url()).pathname}`);
  });
  await page.goto(origins.get("svelte") ?? "");
  await expect(page.locator("main"), failures.join("\n")).toBeVisible();
  expect(failures).toEqual([]);
  const host = page.locator("frames-inspector");
  await host.getByRole("button", { name: "Inspect", exact: true }).click();
  for (const [selector, file, token] of [
    ["main", "src/App.svelte", "<main>"],
    ["h1", "src/App.svelte", "<h1>"],
    ["article", "src/Card.svelte", "<article>"],
    ["h2", "src/Card.svelte", "<h2>"],
    ["article button", "src/App.svelte", "<button "],
    ["ul", "src/App.svelte", "<ul>"],
    ["li:nth-child(1)", "src/App.svelte", "<li>"],
    ["li:nth-child(2)", "src/App.svelte", "<li>"],
  ]) {
    const text = await readFile(`examples/svelte-app/${file}`, "utf8");
    const prefix = text.slice(0, text.indexOf(token));
    const target = page.locator(selector).first();
    const point = await target.evaluate((element) => {
      const box = element.getBoundingClientRect();
      for (
        let y = Math.max(0, box.top) + 1;
        y < Math.min(innerHeight, box.bottom);
        y += 3
      )
        for (
          let x = Math.max(0, box.left) + 1;
          x < Math.min(innerWidth, box.right);
          x += 5
        )
          if (document.elementFromPoint(x, y) === element) return { x, y };
      return null;
    });
    if (!point) throw new Error(`No exposed click point for ${selector}`);
    await page.mouse.click(point.x, point.y);
    await expect(host.locator("li pre")).toContainText(`"file": "${file}"`);
    const snapshot = JSON.parse(
      (await host.locator("li pre").textContent()) ?? "null",
    );
    expect(snapshot.source).toEqual({
      file,
      line: prefix.split("\n").length,
      column: prefix.length - prefix.lastIndexOf("\n"),
    });
  }
  const sourceFile = "examples/svelte-app/src/App.svelte";
  const original = await readFile(sourceFile, "utf8");
  try {
    await writeFile(sourceFile, original.replace("<main>", "\n<main>"));
    const prefix = original.slice(0, original.indexOf("<h1>"));
    await expect(page.locator("h1")).toHaveAttribute(
      "data-frames-line",
      String(prefix.split("\n").length + 1),
    );
    await page.locator("h1").click({ position: { x: 3, y: 3 } });
    await expect(host.locator("li pre")).toContainText(
      `"line": ${prefix.split("\n").length + 1}`,
    );
    await page.locator("h1").evaluate((element) => {
      for (const key of [
        "data-frames-file",
        "data-frames-line",
        "data-frames-column",
      ])
        element.removeAttribute(key);
    });
    await expect(host.locator("li pre")).toContainText("Source unavailable");
    await expect(host.locator("li pre")).toContainText("Project dashboard");
  } finally {
    await writeFile(sourceFile, original);
  }
});
