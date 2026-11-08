import { type ChildProcess, spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { expect, test } from "@playwright/test";

let server: Server;
let cli: ChildProcess;
let origin: string;
const upstreamRequests: string[] = [];
const token = "frames-browser-test-token-123456789";
test.beforeAll(async () => {
  server = createServer((request, response) => {
    upstreamRequests.push(request.url ?? "");
    expect(request.headers.cookie ?? "").not.toContain("frames_access");
    expect(request.headers["x-frames-token"]).toBeUndefined();
    response.setHeader("content-type", "text/html");
    response.setHeader("x-frame-options", "DENY");
    response.setHeader(
      "content-security-policy",
      "default-src 'self'; script-src 'self'; frame-ancestors 'none'",
    );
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
      "packages/daemon/dist/cli.js",
      "proxy",
      `http://127.0.0.1:${address.port}`,
      "--host",
      "0.0.0.0",
    ],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "development", FRAMES_TOKEN: token },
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

test("remote login cookie authenticates live frames and inspector without exposing credentials", async ({
  page,
  context,
}) => {
  expect((await page.goto(`${origin}/frames`))?.status()).toBe(401);
  expect(upstreamRequests).not.toContain("/frames");
  await page.goto(`${origin}/__frames/auth`);
  await page.getByLabel("Access token").fill(token);
  const submitted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/__frames/auth") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "Connect" }).click();
  const result = await submitted;
  expect(result.status()).toBe(303);
  await page.waitForURL(`${origin}/`);
  const cookies = await context.cookies(origin);
  expect(
    cookies.find((cookie) => cookie.name === "frames_access"),
  ).toMatchObject({ httpOnly: true, sameSite: "Strict" });
  await page.goto(`${origin}/frames`);
  await expect(page.frameLocator("iframe").getByRole("heading")).toHaveText(
    "Framed app",
  );
  await expect(
    page
      .frameLocator("iframe")
      .getByRole("button", { name: "Inspect", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.cookie)).not.toContain(token);
  expect(upstreamRequests).not.toContain("/__frames/auth");
  expect(upstreamRequests).not.toContain("/__frames/inspector.js");
});
