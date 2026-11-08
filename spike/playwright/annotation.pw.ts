import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

let server: Server, assetServer: Server, cli: ChildProcess;
let origin = "",
  project = "",
  assetsOrigin = "";
const requests: { screenshotData?: string; id: string }[] = [];
test.beforeAll(async () => {
  await mkdir(".frames/dist", { recursive: true });
  project = await mkdtemp(resolve(".frames/dist/annotate-project-"));
  assetServer = createServer((_request, response) => {
    response.setHeader("content-type", "image/svg+xml");
    response.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="#00aa44"/></svg>',
    );
  });
  await new Promise<void>((done) => assetServer.listen(0, "127.0.0.1", done));
  const assetAddress = assetServer.address();
  if (!assetAddress || typeof assetAddress === "string")
    throw new Error("Missing asset port");
  assetsOrigin = `http://127.0.0.1:${assetAddress.port}`;
  server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(
      `<!doctype html><html><head><style>body { margin: 24px; font: 16px Arial; } #target { display: block; width: 160px; height: 60px; background: #3366cc; color: white; margin: 40px 0; border: 0; } #other { display: block; width: 120px; } img { display: block; margin-top: 40px; }</style></head><body><h1>Annotate fixture</h1><button id="target">Capture me</button><span id="other">Second target</span><img id="opaque" src="${assetsOrigin}/opaque.svg" width="80" height="60"></body></html>`,
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  cli = spawn(
    "bun",
    [
      "run",
      resolve("packages/daemon/dist/cli.js"),
      "proxy",
      `http://127.0.0.1:${address.port}`,
    ],
    {
      cwd: project,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "development" },
    },
  );
  origin = await new Promise<string>((done, fail) => {
    let output = "";
    const timer = setTimeout(
      () => fail(new Error(`Proxy startup timeout: ${output}`)),
      10000,
    );
    cli.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    cli.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`Proxy exited ${code}: ${output}`));
    });
    cli.stdout?.on("data", (bytes) => {
      output += String(bytes);
      const url = output
        .split(/\r?\n/)
        .find((line) => /^http:\/\/127\.0\.0\.1:\d+$/.test(line));
      if (url) {
        clearTimeout(timer);
        done(url);
      }
    });
    cli.stderr?.on("data", (bytes) => {
      output += String(bytes);
    });
  });
});
test.afterAll(async () => {
  if (cli && cli.exitCode === null && cli.signalCode === null) {
    const stopped = new Promise<void>((done) => cli.once("exit", () => done()));
    cli.kill("SIGTERM");
    await stopped;
  }
  for (const fixture of [server, assetServer])
    if (fixture) await new Promise<void>((done) => fixture.close(() => done()));
});
test("comment captures cropped PNG and DOM context lazily; response loss retries without duplicate records", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  let captureLoads = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/capture.js")) captureLoads++;
    if (
      request.url().endsWith("/__frames/annotations") &&
      request.method() === "POST"
    )
      requests.push(request.postDataJSON());
  });
  await page.goto(origin);
  expect(captureLoads).toBe(0);
  const host = page.locator("frames-inspector");
  await host.getByRole("button", { name: "Inspect", exact: true }).click();
  await page.locator("#target").click();
  await host.getByLabel("Comment", { exact: true }).fill("Reduce the spacing");
  let loseResponse = true;
  await page.route("**/__frames/annotations", async (route) => {
    const response = await route.fetch();
    if (loseResponse) {
      loseResponse = false;
      await route.fulfill({
        status: 503,
        json: { error: "Response lost after save" },
      });
    } else await route.fulfill({ response });
  });
  await host
    .getByRole("button", { name: "Save annotation", exact: true })
    .click();
  await expect(host.getByRole("alert")).toContainText(
    "Response lost after save",
    { timeout: 20000 },
  );
  await host.getByRole("button", { name: "Retry save", exact: true }).click();
  await expect(host.getByRole("alert")).toHaveText("Saved 1 annotation");
  expect(captureLoads).toBe(1);
  expect(requests.length).toBe(2);
  expect(requests[0]).toEqual(requests[1]);
  expect(requests[0].screenshotData).toMatch(/^data:image\/png;base64,/);
  const files = await readdir(`${project}/.frames/annotations`);
  expect(files).toHaveLength(1);
  const annotation = JSON.parse(
    await readFile(`${project}/.frames/annotations/${files[0]}`, "utf8"),
  );
  expect(annotation).toMatchObject({
    version: 1,
    status: "pending",
    comment: "Reduce the spacing",
    route: "/",
    viewport: { width: 768, height: 900 },
    target: { selector: "#target", box: { w: 160, h: 60 } },
    replies: [],
  });
  expect(annotation.target.source).toBeUndefined();
  expect(annotation.target.html).toContain("Capture me");
  expect(annotation.target.styles.padding).toBeDefined();
  const png = await readFile(resolve(project, annotation.screenshot));
  expect(png.readUInt32BE(16)).toBe(160);
  expect(png.readUInt32BE(20)).toBe(60);
});
test("opaque cross-origin image uses native browser fallback and preserves image pixels", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(origin);
  await page
    .locator("#opaque")
    .evaluate((image) => (image as HTMLImageElement).decode());
  const host = page.locator("frames-inspector");
  await host.getByRole("button", { name: "Inspect", exact: true }).click();
  await page.locator("#opaque").click();
  await host
    .getByLabel("Comment", { exact: true })
    .fill("Check image fidelity");
  let payload: { id: string; screenshotData?: string } | undefined;
  page.on("request", (request) => {
    if (
      request.url().endsWith("/__frames/annotations") &&
      request.method() === "POST"
    )
      payload = request.postDataJSON();
  });
  await host
    .getByRole("button", { name: "Save annotation", exact: true })
    .click();
  await expect(host.getByRole("alert")).toHaveText("Saved 1 annotation", {
    timeout: 30000,
  });
  expect(payload?.screenshotData).toBeUndefined();
  const png = await readFile(`${project}/.frames/shots/${payload?.id}.png`);
  expect(png.readUInt32BE(16)).toBe(80);
  expect(png.readUInt32BE(20)).toBe(60);
  const rgba = await page.evaluate(
    async (dataUrl) => {
      const image = new Image();
      image.src = dataUrl;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Missing canvas");
      context.drawImage(image, 0, 0);
      return [...context.getImageData(40, 30, 1, 1).data];
    },
    `data:image/png;base64,${png.toString("base64")}`,
  );
  expect(rgba).toEqual([0, 170, 68, 255]);
});

test("multi-select captures one record per target and supports cancelling a failed batch", async ({
  page,
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto(origin);
  const host = page.locator("frames-inspector");
  await host.getByRole("button", { name: "Inspect", exact: true }).click();
  await page.locator("#target").click();
  await page.locator("#other").click({ modifiers: ["Shift"] });
  await host
    .getByLabel("Comment", { exact: true })
    .fill("Align both targets <script>inert</script>");
  let rejectOnce = true;
  await page.route("**/__frames/annotations", async (route) => {
    if (rejectOnce) {
      rejectOnce = false;
      await route.fulfill({
        status: 503,
        json: { error: "Temporary storage failure" },
      });
    } else await route.continue();
  });
  await host
    .getByRole("button", { name: "Save annotation", exact: true })
    .click();
  await expect(host.getByRole("alert")).toContainText(
    "Temporary storage failure",
    { timeout: 20000 },
  );
  await host
    .getByRole("button", { name: "Cancel remaining", exact: true })
    .click();
  await expect(host.getByLabel("Comment", { exact: true })).toBeEnabled();
  await host
    .getByRole("button", { name: "Save annotation", exact: true })
    .click();
  await expect(host.getByRole("alert")).toHaveText("Saved 2 annotations", {
    timeout: 20000,
  });
  const files = await readdir(`${project}/.frames/annotations`);
  const records = await Promise.all(
    files.map(async (file) =>
      JSON.parse(
        await readFile(`${project}/.frames/annotations/${file}`, "utf8"),
      ),
    ),
  );
  const batch = records.filter(
    (record) => record.comment === "Align both targets <script>inert</script>",
  );
  expect(batch).toHaveLength(2);
  expect(batch.map((record) => record.target.selector).sort()).toEqual([
    "#other",
    "#target",
  ]);
  expect(new Set(batch.map((record) => record.id)).size).toBe(2);
});

test("native fallback rejects changed DOM state and leaves no annotation", async ({
  page,
}) => {
  await page.goto(origin);
  const draft = await page.locator("#target").evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      version: 1,
      id: `ann_${"f".repeat(32)}`,
      createdAt: new Date().toISOString(),
      comment: "Fallback mismatch",
      route: "/",
      viewport: { width: innerWidth, height: innerHeight },
      target: {
        selector: "#target",
        html: "<button>Different unsaved state</button>",
        styles: {},
        box: { x: box.x, y: box.y, w: box.width, h: box.height },
      },
    };
  });
  const response = await page.request.post(`${origin}/__frames/annotations`, {
    headers: { origin },
    data: draft,
  });
  expect(response.status()).toBe(422);
  await expect(
    readFile(`${project}/.frames/annotations/${draft.id}.json`),
  ).rejects.toThrow();
});
