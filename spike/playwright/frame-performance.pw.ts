import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";

let server: Server;
let cli: ChildProcess;
let origin: string;
let project: string;
const pulses = new Map<string, number>();
test.beforeAll(async () => {
  await mkdir(".frames/dist", { recursive: true });
  project = await mkdtemp(resolve(".frames/dist/performance-browser-"));
  server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    if (url.pathname === "/pulse") {
      const id = url.searchParams.get("n") ?? "";
      pulses.set(id, (pulses.get(id) ?? 0) + 1);
      response.writeHead(204);
      response.end();
      return;
    }
    response.setHeader("content-type", "text/html");
    response.end(
      `<!doctype html><style>body{margin:0}.color{height:200px;background:rgb(240,20,20)}</style><div class="color"></div><button onclick="this.textContent='Clicked '+(++window.clicks)">Clicked 0</button><script>window.clicks=0;setInterval(()=>fetch('/pulse?n='+new URL(location.href).searchParams.get('n')),150);</script>`,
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
      resolve("packages/daemon/dist/cli.js"),
      "proxy",
      `http://127.0.0.1:${address.port}`,
    ],
    {
      cwd: project,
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

test("six visible frames respond, offscreen frames unload to a PNG and resume on return", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 1200 });
  await page.goto(`${origin}/__frames/canvas/`);
  for (let i = 1; i <= 6; i++) {
    await page.getByLabel("Route", { exact: true }).fill(`/app?n=${i}`);
    await page.getByLabel("Viewport width").selectOption("390");
    await page.getByRole("button", { name: "Add frame", exact: true }).click();
  }
  for (let i = 0; i < 5; i++)
    await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  await expect(
    page.locator('.live-frame[data-frame-state="live"]'),
  ).toHaveCount(6);
  await expect(page.locator(".live-frame iframe")).toHaveCount(6);
  const latency: number[] = [];
  for (let i = 1; i <= 6; i++) {
    const button = page
      .frameLocator(`iframe[title="/app?n=${i} at 390 px"]`)
      .getByRole("button", { name: "Clicked 0", exact: true });
    const start = performance.now();
    await button.click();
    await expect(
      page
        .frameLocator(`iframe[title="/app?n=${i} at 390 px"]`)
        .getByRole("button", { name: "Clicked 1", exact: true }),
    ).toBeVisible();
    latency.push(Math.round(performance.now() - start));
  }
  expect(Math.max(...latency)).toBeLessThan(1500);
  expect(latency.reduce((a, b) => a + b, 0)).toBeLessThan(6000);
  const workspace = await page.getByTestId("workspace").boundingBox();
  if (!workspace) throw new Error("Missing workspace");
  await page.mouse.move(workspace.x + 650, workspace.y + workspace.height - 30);
  await page.mouse.down();
  await page.mouse.move(workspace.x + 10, workspace.y + workspace.height - 30, {
    steps: 12,
  });
  await page.mouse.up();
  const first = page.getByRole("region", {
    name: "/app?n=1 at 390 px",
    exact: true,
  });
  await expect(first).toHaveAttribute("data-frame-state", "paused");
  await expect(first.locator("iframe")).toHaveCount(0);
  const image = first.getByRole("img", {
    name: "Paused snapshot of /app?n=1 at 390 px",
    exact: true,
  });
  await expect(image).toHaveAttribute("src", /^data:image\/png;base64,/);
  expect(
    await image.evaluate((element) => {
      const canvas = document.createElement("canvas");
      canvas.width = 390;
      canvas.height = 900;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Missing context");
      context.drawImage(element as HTMLImageElement, 0, 0);
      return [...context.getImageData(20, 20, 1, 1).data];
    }),
  ).toEqual([240, 20, 20, 255]);
  await expect.poll(() => pulses.get("1") ?? 0).toBeGreaterThan(0);
  await page.waitForTimeout(250);
  const stopped = pulses.get("1");
  await page.waitForTimeout(450);
  expect(pulses.get("1")).toBe(stopped);
  await page.getByRole("button", { name: "Reset view", exact: true }).click();
  await expect(first).toHaveAttribute("data-frame-state", "live");
  await expect(first.locator("iframe")).toHaveCount(1);
  await expect.poll(() => pulses.get("1") ?? 0).toBeGreaterThan(stopped ?? 0);
  await expect(
    page
      .frameLocator('iframe[title="/app?n=1 at 390 px"]')
      .getByRole("button", { name: "Clicked 0", exact: true }),
  ).toBeVisible();
  await writeFile(
    ".frames/dist/m2-frame-performance.json",
    JSON.stringify(
      {
        visibleFrames: 6,
        clickLatencyMs: latency,
        pausedPixel: [240, 20, 20, 255],
        networkStoppedWhilePaused: true,
        resumeReloaded: true,
      },
      null,
      2,
    ),
  );
});

test("failed snapshot capture keeps the offscreen app live", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1800, height: 1200 });
  await page.route("**/__frames/canvas/capture.js", (route) => route.abort());
  await page.goto(`${origin}/__frames/canvas/`);
  await page.getByLabel("Route", { exact: true }).fill("/app?n=failure");
  await page.getByLabel("Viewport width").selectOption("390");
  await page.getByRole("button", { name: "Add frame", exact: true }).click();
  const frame = page.getByRole("region", {
    name: "/app?n=failure at 390 px",
    exact: true,
  });
  await expect(frame).toHaveAttribute("data-frame-state", "live");
  const box = await page.getByTestId("workspace").boundingBox();
  if (!box) throw new Error("Missing workspace");
  await page.mouse.move(box.x + 650, box.y + box.height - 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 10, box.y + box.height - 30, { steps: 12 });
  await page.mouse.up();
  await expect(frame).toHaveAttribute("data-frame-state", "unavailable");
  await expect(frame.locator("iframe")).toHaveCount(1);
  await expect(frame.locator("img")).toHaveCount(0);
  await expect(frame.getByRole("status")).toHaveText(
    "Snapshot unavailable; keeping this frame live",
  );
});
