import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";

let server: Server;
let cli: ChildProcess;
let origin: string;
const upstreamRequests: string[] = [];
test.beforeAll(async () => {
  server = createServer((request, response) => {
    upstreamRequests.push(request.url ?? "");
    if (request.url === "/counter.js") {
      response.setHeader("content-type", "text/javascript");
      response.end(
        "document.querySelector('button').onclick = (event) => event.target.textContent = 'clicked';",
      );
      return;
    }
    response.setHeader("content-type", "text/html");
    response.setHeader("x-frame-options", "DENY");
    response.setHeader(
      "content-security-policy",
      "default-src 'self'; script-src 'self'; frame-ancestors 'none'",
    );
    response.end(
      request.url === "/frames"
        ? '<!doctype html><iframe src="/app"></iframe>'
        : '<!doctype html><h1>Framed app</h1><button>ready</button><script src="/counter.js"></script>',
    );
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  cli = spawn(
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
  origin = await new Promise<string>((done, fail) => {
    let output = "";
    const timeout = setTimeout(
      () => fail(new Error(`CLI startup timeout: ${output}`)),
      10_000,
    );
    cli.on("error", (error) => {
      clearTimeout(timeout);
      fail(error);
    });
    cli.on("exit", (code) => {
      clearTimeout(timeout);
      fail(new Error(`CLI exited ${code}: ${output}`));
    });
    cli.stdout?.on("data", (bytes) => {
      output += bytes.toString();
      const url = output
        .split(/\r?\n/)
        .find((line) => /^http:\/\/127\.0\.0\.1:\d+$/.test(line));
      if (url) {
        clearTimeout(timeout);
        done(url);
      }
    });
    cli.stderr?.on("data", (bytes) => {
      output += bytes.toString();
    });
  });
});
test.afterAll(async () => {
  if (cli && cli.exitCode === null && cli.signalCode === null) {
    const exited = new Promise<void>((done) => cli.once("exit", () => done()));
    cli.kill("SIGTERM");
    await exited;
  }
  if (server)
    await new Promise<void>((done, fail) =>
      server.close((error) => (error ? fail(error) : done())),
    );
});

test("canvas adds route presets, preserves live app clicks, moves, pans, zooms and removes frames", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto(`${origin}/__frames/canvas/`);
  await expect(
    page.getByText("Your app, across every viewport."),
  ).toBeVisible();
  for (const [route, width] of [
    ["/mobile", "390"],
    ["/tablet", "768"],
    ["/desktop", "1440"],
  ]) {
    await page.getByLabel("Route", { exact: true }).fill(route);
    await page.getByLabel("Viewport width").selectOption(width);
    await page.getByRole("button", { name: "Add frame", exact: true }).click();
    await expect(
      page.locator(`iframe[title="${route} at ${width} px"]`),
    ).toHaveAttribute("width", width);
    await expect(
      page
        .frameLocator(`iframe[title="${route} at ${width} px"]`)
        .getByRole("heading", { name: "Framed app" }),
    ).toBeVisible();
  }
  const mobile = page.frameLocator('iframe[title="/mobile at 390 px"]');
  await mobile.getByRole("button", { name: "ready", exact: true }).click();
  await expect(
    mobile.getByRole("button", { name: "clicked", exact: true }),
  ).toBeVisible();
  const frame = page.getByRole("region", {
    name: "/mobile at 390 px",
    exact: true,
  });
  const before = await frame.getAttribute("style");
  const header = frame.locator(".frame-header");
  const box = await header.boundingBox();
  if (!box) throw new Error("Missing header bounds");
  await page.mouse.move(box.x + 40, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 140, box.y + 70, { steps: 10 });
  await page.mouse.up();
  await expect.poll(() => frame.getAttribute("style")).not.toBe(before);
  await page.getByRole("button", { name: "Arrange", exact: true }).click();
  await expect(frame).toHaveAttribute("style", /translate\(0px, 0px\)/);
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  await expect(page.getByLabel("Zoom level")).toHaveText("80%");
  const camera = page.getByTestId("camera");
  const cameraBefore = await camera.getAttribute("style");
  const workspace = await page.getByTestId("workspace").boundingBox();
  if (!workspace) throw new Error("Missing workspace bounds");
  await page.mouse.move(workspace.x + 5, workspace.y + workspace.height - 10);
  await page.mouse.down();
  await page.mouse.move(workspace.x + 80, workspace.y + workspace.height - 30, {
    steps: 10,
  });
  await page.mouse.up();
  await expect.poll(() => camera.getAttribute("style")).not.toBe(cameraBefore);
  await page.mouse.move(workspace.x + 5, workspace.y + workspace.height - 10);
  await page.mouse.wheel(0, 120);
  await expect(page.getByLabel("Zoom level")).not.toHaveText("80%");
  await page.getByRole("button", { name: "Reset view", exact: true }).click();
  await expect(page.getByLabel("Zoom level")).toHaveText("100%");
  await page
    .getByRole("button", { name: "Remove /mobile at 390 px", exact: true })
    .click();
  await expect(page.locator('iframe[title="/mobile at 390 px"]')).toHaveCount(
    0,
  );
  await page.getByLabel("Route", { exact: true }).fill("//evil.test");
  await page.getByRole("button", { name: "Add frame", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(2);
  expect(upstreamRequests).not.toContain("/__frames/canvas/");
  expect(
    (
      await page.request.get(`${origin}/__frames/canvas/not-a-file.js`)
    ).status(),
  ).toBe(404);
});

test("canvas inspectors isolate hover, multiselection, readouts and click blocking per frame", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1100 });
  await page.goto(`${origin}/__frames/canvas/`);
  for (const route of ["/first", "/second"]) {
    await page.getByLabel("Route", { exact: true }).fill(route);
    await page.getByLabel("Viewport width").selectOption("768");
    await page.getByRole("button", { name: "Add frame", exact: true }).click();
  }
  const first = page.frameLocator('iframe[title="/first at 768 px"]');
  const second = page.frameLocator('iframe[title="/second at 768 px"]');
  const inspector = first.locator("frames-inspector");
  const other = second.locator("frames-inspector");
  const toggle = inspector.getByRole("button", {
    name: "Inspect",
    exact: true,
  });
  const appButton = first.getByRole("button", { name: "ready", exact: true });
  const before = await appButton.evaluate((element) => ({
    background: getComputedStyle(element).backgroundColor,
    padding: getComputedStyle(element).padding,
  }));
  await toggle.click();
  await appButton.hover();
  await expect(inspector.locator('[data-kind="hover"]')).toHaveCount(1);
  const highlight = await inspector
    .locator('[data-kind="hover"]')
    .boundingBox();
  const target = await appButton.boundingBox();
  expect(highlight?.width).toBeCloseTo(target?.width ?? 0, 1);
  await appButton.click();
  await expect(inspector.getByRole("status")).toContainText("1 selected");
  await expect(appButton).toHaveText("ready");
  const snapshot = JSON.parse(
    (await inspector.locator("li pre").textContent()) ?? "null",
  );
  expect(snapshot.tag).toBe("button");
  expect(snapshot.html).toContain("ready");
  expect(snapshot.source).toBe("Source unavailable");
  expect(snapshot.selector).toBeTruthy();
  expect(snapshot.styles).toHaveProperty("padding");
  expect(snapshot.box.w).toBeGreaterThan(0);
  await first
    .getByRole("heading", { name: "Framed app" })
    .click({ modifiers: ["Shift"] });
  await expect(inspector.getByRole("status")).toContainText("2 selected");
  await appButton.click({ modifiers: ["Shift"] });
  await expect(inspector.getByRole("status")).toContainText("1 selected");
  await expect(inspector.locator("li pre")).toContainText('"tag": "h1"');
  await expect(other.getByRole("status")).toHaveText("Inspect mode off");
  await other.getByRole("button", { name: "Inspect", exact: true }).click();
  await expect(other.getByRole("status")).toContainText("0 selected");
  await expect(inspector.getByRole("status")).toContainText("1 selected");
  await toggle.click();
  await expect(inspector.locator(".box")).toHaveCount(0);
  expect(
    await appButton.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      padding: getComputedStyle(element).padding,
    })),
  ).toEqual(before);
  await appButton.click();
  await expect(
    first.getByRole("button", { name: "clicked", exact: true }),
  ).toBeVisible();
  await expect(other.getByRole("status")).toContainText("0 selected");
});
