import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { sampleDraft } from "../../packages/daemon/src/shell/annotation-fixture";

let server: Server;
let cli: ChildProcess;
let origin: string;
let project: string;
const upstreamRequests: string[] = [];
test.beforeAll(async () => {
  await mkdir(".frames/dist", { recursive: true });
  project = await mkdtemp(resolve(".frames/dist/queue-browser-"));
  server = createServer((request, response) => {
    upstreamRequests.push(request.url ?? "");
    response.setHeader("content-type", "text/html");
    response.end(
      request.url === "/frames"
        ? '<!doctype html><iframe src="/app"></iframe>'
        : "<!doctype html><h1>Framed app</h1>",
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

test("pending queue edits, reorders and deletes persist across reload and update other canvases", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto(`${origin}/__frames/canvas/`);
  const queue = page.getByRole("complementary", {
    name: "Pending annotations",
  });
  await expect(
    queue.getByText(
      "Select an element in a frame and save a comment to add it here.",
    ),
  ).toBeVisible();
  const first = sampleDraft();
  const second = {
    ...first,
    id: `ann_${"b".repeat(32)}`,
    comment: "Second comment",
  };
  for (const draft of [first, second]) {
    const response = await page.request.post(`${origin}/__frames/annotations`, {
      headers: { origin },
      data: draft,
    });
    expect(response.status()).toBe(201);
  }
  const cards = queue.locator(".queue-list > li");
  await expect(cards).toHaveCount(2);
  const card = queue.locator(`[data-annotation-id="${first.id}"]`);
  await card.getByLabel("Annotation comment").fill("Updated in queue");
  await card.getByRole("button", { name: "Save comment", exact: true }).click();
  await expect
    .poll(
      async () =>
        JSON.parse(
          await readFile(
            `${project}/.frames/annotations/${first.id}.json`,
            "utf8",
          ),
        ).comment,
    )
    .toBe("Updated in queue");
  await expect(
    card.getByRole("button", { name: "Save comment", exact: true }),
  ).toBeEnabled();
  await queue
    .locator(`[data-annotation-id="${second.id}"]`)
    .getByRole("button", { name: "Move annotation up", exact: true })
    .click();
  await expect(cards.first()).toHaveAttribute("data-annotation-id", second.id);
  await page.reload();
  await expect(cards.first()).toHaveAttribute("data-annotation-id", second.id);
  await expect(card.getByLabel("Annotation comment")).toHaveValue(
    "Updated in queue",
  );
  await queue
    .locator(`[data-annotation-id="${second.id}"]`)
    .getByRole("button", { name: "Delete annotation", exact: true })
    .click();
  await expect(cards).toHaveCount(1);
  await expect(
    readFile(`${project}/.frames/annotations/${second.id}.json`),
  ).rejects.toThrow();
  await expect(
    readFile(`${project}/.frames/shots/${second.id}.png`),
  ).rejects.toThrow();
  const mirror = await context.newPage();
  try {
    await mirror.goto(`${origin}/__frames/canvas/`);
    await expect(mirror.locator(".queue-list > li")).toHaveCount(1);
    await page.getByLabel("Route", { exact: true }).fill("/app");
    await page.getByLabel("Viewport width").selectOption("390");
    await page.getByRole("button", { name: "Add frame", exact: true }).click();
    const frame = page.frameLocator('iframe[title="/app at 390 px"]');
    const inspector = frame.locator("frames-inspector");
    await inspector
      .getByRole("button", { name: "Inspect", exact: true })
      .click();
    await frame
      .getByRole("heading", { name: "Framed app" })
      .click({ position: { x: 3, y: 3 } });
    await inspector
      .getByLabel("Comment", { exact: true })
      .fill("Created from live frame");
    await inspector
      .getByRole("button", { name: "Save annotation", exact: true })
      .click();
    await expect(inspector.getByRole("alert")).toHaveText(
      "Saved 1 annotation",
      { timeout: 20000 },
    );
    await expect(cards).toHaveCount(2);
    await expect(mirror.locator(".queue-list > li")).toHaveCount(2);
  } finally {
    await mirror.close();
  }
});
