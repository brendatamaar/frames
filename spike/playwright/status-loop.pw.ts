import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";
import { sampleDraft } from "../../packages/daemon/src/shell/annotation-fixture";

let vite: ViteDevServer, child: ChildProcess, origin: string, project: string;
const cli = resolve("packages/daemon/dist/cli.js"),
  run = promisify(execFile);
test.beforeAll(async () => {
  await mkdir(".frames/dist", { recursive: true });
  project = await mkdtemp(resolve(".frames/dist/status-browser-"));
  vite = await createServer({
    root: resolve("examples/react-app"),
    server: { host: "127.0.0.1", port: 0 },
    logLevel: "error",
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  if (!address || typeof address === "string")
    throw new Error("Missing Vite port");
  child = spawn("bun", [cli, "proxy", `http://127.0.0.1:${address.port}`], {
    cwd: project,
    env: { ...process.env, NODE_ENV: "development" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  origin = await new Promise<string>((done, fail) => {
    let output = "";
    const timer = setTimeout(
      () => fail(new Error(`Startup timeout: ${output}`)),
      10000,
    );
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      fail(new Error(`Exit ${code}: ${output}`));
    });
    child.stderr?.on("data", (data) => {
      output += data.toString();
    });
    child.stdout?.on("data", (data) => {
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
});
test.afterAll(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>((done) =>
      child.once("exit", () => done()),
    );
    child.kill("SIGTERM");
    await exited;
  }
  await vite?.close();
});
test("canvas follows pending → sent → applied → resolved while real code hot-reloads", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto(`${origin}/__frames/canvas/`);
  await page.getByLabel("Route", { exact: true }).fill("/");
  await page.getByLabel("Viewport width").selectOption("390");
  await page.getByRole("button", { name: "Add frame", exact: true }).click();
  const frame = page.frameLocator('iframe[title="/ at 390 px"]');
  await expect(frame.getByRole("heading", { level: 1 })).toHaveText(
    "Project dashboard",
  );
  const draft = sampleDraft();
  expect(
    (
      await page.request.post(`${origin}/__frames/annotations`, {
        headers: { origin },
        data: draft,
      })
    ).status(),
  ).toBe(201);
  const card = page.locator(`[data-annotation-id="${draft.id}"]`);
  await expect(
    card.getByRole("button", { name: "Save comment", exact: true }),
  ).toBeVisible();
  const preview = await run("bun", [cli, "send", origin], { cwd: project });
  expect(preview.stdout).toContain(draft.comment);
  await expect(
    card.getByRole("button", { name: "Save comment", exact: true }),
  ).toBeVisible();
  await run(
    "bun",
    [cli, "send", origin, "--", "bun", "-e", "await Bun.stdin.text()"],
    { cwd: project },
  );
  await expect(card.getByText("sent · /", { exact: true })).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Resolve annotation" }),
  ).toHaveCount(0);
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await page.request.post(`${origin}/__frames/mcp`, {
      headers: {
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-03-26",
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
    });
    expect(response.status()).toBe(200);
    const result = await response.json();
    expect(result.error).toBeUndefined();
    expect(result.result.isError).not.toBe(true);
  };
  const path = "examples/react-app/src/main.tsx",
    original = await readFile(path, "utf8");
  try {
    await frame
      .locator("body")
      .evaluate((element) =>
        element.setAttribute("data-hmr-identity", "preserved"),
      );
    await writeFile(
      path,
      original.replace("Project dashboard", "Updated project dashboard"),
    );
    await expect(frame.getByRole("heading", { level: 1 })).toHaveText(
      "Updated project dashboard",
    );
    await expect(frame.locator("body")).toHaveAttribute(
      "data-hmr-identity",
      "preserved",
    );
    await call("reply", { id: draft.id, comment: "Updated real source" });
    await call("mark_applied", { id: draft.id });
    await expect(
      card.getByText("Agent: Updated real source", { exact: true }),
    ).toBeVisible();
    await expect(card.getByText("applied · /", { exact: true })).toBeVisible();
    await card
      .getByRole("button", { name: "Resolve annotation", exact: true })
      .click();
    await expect(card.getByText("resolved · /", { exact: true })).toBeVisible();
    await page.reload();
    await expect(card.getByText("resolved · /", { exact: true })).toBeVisible();
    await expect(
      card.getByRole("button", { name: "Resolve annotation" }),
    ).toHaveCount(0);
    expect(
      JSON.parse(
        await readFile(
          resolve(project, ".frames/annotations", `${draft.id}.json`),
          "utf8",
        ),
      ).status,
    ).toBe("resolved");
  } finally {
    await writeFile(path, original);
  }
});
