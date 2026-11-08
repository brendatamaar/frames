import { type ChildProcess, execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { sampleDraft } from "../../packages/daemon/src/shell/annotation-fixture";

const run = promisify(execFile);
let root: string, origin: string, child: ChildProcess, server: Server;
test.beforeAll(async () => {
  await mkdir(".frames/dist", { recursive: true });
  root = await mkdtemp(resolve(".frames/dist/variants-browser-"));
  await writeFile(resolve(root, ".gitignore"), ".frames/\nnode_modules/\n");
  await writeFile(resolve(root, "message.txt"), "original");
  for (const args of [
    ["init"],
    ["add", "."],
    [
      "-c",
      "user.name=Frames Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "fixture",
    ],
  ])
    await run("git", args, { cwd: root });
  server = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><h1>Original project</h1>");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing port");
  child = spawn(
    "bun",
    [
      resolve("packages/daemon/dist/cli.js"),
      "proxy",
      `http://127.0.0.1:${address.port}`,
    ],
    {
      cwd: root,
      env: { ...process.env, NODE_ENV: "development" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  origin = await new Promise<string>((done, fail) => {
    let output = "";
    const timer = setTimeout(
      () => fail(new Error(`Startup timeout: ${output}`)),
      10000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.once("exit", (code) => {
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
  if (server)
    await new Promise<void>((done, fail) =>
      server.close((error) => (error ? fail(error) : done())),
    );
});
test("canvas compares isolated agent variants side by side and picks one without committing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1100 });
  await page.goto(`${origin}/__frames/canvas/`);
  expect(
    (
      await page.request.post(`${origin}/__frames/annotations`, {
        headers: { origin },
        data: sampleDraft(),
      })
    ).status(),
  ).toBe(201);
  const panel = page.getByRole("region", {
    name: "Agent variants",
    exact: true,
  });
  const dev =
    "Bun.serve({hostname:'127.0.0.1',port:Number(process.env.PORT),fetch:async()=>new Response('<!doctype html><h1>'+await Bun.file('message.txt').text()+'</h1>',{headers:{'content-type':'text/html'}})})";
  for (const name of ["Alpha", "Beta"]) {
    await panel.getByLabel("Variant name", { exact: true }).fill(name);
    await panel
      .getByLabel("Dev server command", { exact: true })
      .fill(`bun -e ${JSON.stringify(dev)}`);
    await panel
      .getByLabel("Headless agent command", { exact: true })
      .fill(
        `bun -e ${JSON.stringify(`await Bun.stdin.text(); await Bun.write('message.txt','${name}'); await Bun.write('new.txt','added by ${name}');`)}`,
      );
    await panel
      .getByRole("button", { name: "Start variant", exact: true })
      .click();
    await expect(
      panel
        .getByRole("article", { name: `Variant ${name}`, exact: true })
        .getByRole("heading"),
    ).toHaveText(`${name} · ready`);
  }
  await expect(panel.locator("iframe")).toHaveCount(2);
  for (const name of ["Alpha", "Beta"])
    await expect(
      page.frameLocator(`iframe[title="Variant ${name}"]`).getByRole("heading"),
    ).toHaveText(name);
  expect(await readFile(resolve(root, "message.txt"), "utf8")).toBe("original");
  const urls = await panel
    .locator("iframe")
    .evaluateAll((elements) =>
      elements.map((element) => (element as HTMLIFrameElement).src),
    );
  await panel
    .getByRole("article", { name: "Variant Alpha", exact: true })
    .getByRole("button", { name: "Pick variant", exact: true })
    .click();
  await expect(panel.locator("iframe")).toHaveCount(0);
  expect(await readFile(resolve(root, "message.txt"), "utf8")).toBe("Alpha");
  expect(await readFile(resolve(root, "new.txt"), "utf8")).toBe(
    "added by Alpha",
  );
  expect(
    (await run("git", ["log", "--format=%s"], { cwd: root })).stdout.trim(),
  ).toBe("fixture");
  expect(
    (
      await run("git", ["worktree", "list", "--porcelain"], { cwd: root })
    ).stdout.match(/^worktree /gm),
  ).toHaveLength(1);
  for (const url of urls) await expect(page.request.get(url)).rejects.toThrow();
});
