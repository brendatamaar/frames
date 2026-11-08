import { expect, test } from "bun:test";
import type { WebSocketOptions } from "bun";
import { Effect } from "effect";
import { BunProxyLive } from "./bun-proxy";
import { parseCli } from "./cli-boundary";
import { authorizeRequest } from "./connection-auth";
import { parseConnectionConfig } from "./connection-boundary";
import { ProxyService } from "./proxy-service";

// lib.dom masks the Bun client options overload.
const ClientSocket = WebSocket as unknown as {
  new (url: string, options: WebSocketOptions): WebSocket;
};
const token = "test-only-".padEnd(32, "x");
test("CLI connection options enforce the token boundary without leaking secrets", () => {
  expect(
    parseCli(
      [
        "proxy",
        "https://remote.example",
        "--host",
        "0.0.0.0",
        "--port",
        "4321",
      ],
      undefined,
      token,
    ),
  ).toMatchObject({
    connection: { host: "0.0.0.0", port: 4321, access: { tag: "token" } },
  });
  for (const options of [
    ["--host", "0.0.0.0"],
    ["--host"],
    ["--port", ""],
    ["--port", "1.2"],
    ["--port", "65536"],
    ["--port", "1", "--port", "2"],
    ["--unknown", "value"],
  ])
    expect(() =>
      parseCli(["proxy", "https://example.test", ...options], undefined),
    ).toThrow();
});
test("login boundary requires same-origin bounded forms and never reflects tokens", async () => {
  const config = parseConnectionConfig("0.0.0.0", 0, token);
  const request = (body: string, headers: Record<string, string> = {}) =>
    new Request("http://localhost/__frames/auth", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        "content-type": "application/x-www-form-urlencoded",
        ...headers,
      },
      body,
    });
  for (const [body, headers, status] of [
    [`token=${token}`, { origin: "http://evil.test" }, 403],
    [`token=${token}`, { "content-type": "text/plain" }, 415],
    ["token=wrong", {}, 401],
    [`token=${token}&token=${token}`, {}, 401],
    ["x".repeat(1025), {}, 413],
  ] as const) {
    const response = await authorizeRequest(request(body, headers), config);
    expect(response?.status).toBe(status);
    expect(response?.headers.get("set-cookie")).toBeNull();
    expect(await response?.text()).not.toContain(token);
  }
  const success = await authorizeRequest(request(`token=${token}`), config);
  expect(success?.status).toBe(303);
  expect(success?.headers.get("set-cookie")).toContain(
    "HttpOnly; SameSite=Strict; Path=/",
  );
});
test("real authenticated HTTP and WS reject before forwarding, preserve app auth and clean up", async () => {
  const seen: Headers[] = [];
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      seen.push(new Headers(request.headers));
      if (request.headers.get("upgrade") === "websocket") {
        if (
          server.upgrade(request, {
            headers: { "sec-websocket-protocol": "vite-hmr" },
          })
        )
          return;
        return new Response("bad upgrade", { status: 400 });
      }
      return new Response("upstream", {
        headers: { "set-cookie": "frames_access=overwrite; Path=/" },
      });
    },
    websocket: {
      open(ws) {
        ws.send("hmr-ready");
      },
      message(ws, message) {
        ws.send(message);
      },
    },
  });
  let origin = "";
  let socket: WebSocket | undefined;
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const service = yield* ProxyService;
          const proxy = yield* service.start({
            upstream: upstream.url.origin,
            host: "0.0.0.0",
            token,
            inspectorScript: "/* inspector */",
          });
          origin = proxy.origin;
          yield* Effect.tryPromise(async () => {
            for (const path of ["/", "/__frames/inspector.js", "/ws"])
              expect((await fetch(`${origin}${path}`)).status).toBe(401);
            expect((await fetch(`${origin}/?token=${token}`)).status).toBe(401);
            expect(
              (
                await fetch(origin, {
                  headers: {
                    "x-frames-token": token,
                    origin: "http://evil.test",
                  },
                })
              ).status,
            ).toBe(403);
            expect(seen.length).toBe(0);
            const login = await fetch(`${origin}/__frames/auth`, {
              method: "POST",
              headers: {
                origin,
                "content-type": "application/x-www-form-urlencoded",
              },
              body: `token=${token}`,
              redirect: "manual",
            });
            const cookie = login.headers.get("set-cookie")?.split(";", 1)[0];
            expect(login.status).toBe(303);
            const headers = {
              cookie: `${cookie}; app=keep`,
              authorization: "Bearer app",
              "x-frames-token": token,
              origin,
            };
            const response = await fetch(origin, { headers });
            expect(await response.text()).toBe("upstream");
            expect(response.headers.get("set-cookie")).toBeNull();
            expect(seen[0].get("cookie")).toBe("app=keep");
            expect(seen[0].get("authorization")).toBe("Bearer app");
            expect(seen[0].get("x-frames-token")).toBeNull();
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(
                () => reject(new Error("WS timeout")),
                3000,
              );
              socket = new ClientSocket(`${origin.replace("http", "ws")}/ws`, {
                headers,
                protocols: ["vite-hmr"],
              });
              socket.onerror = (event) => {
                clearTimeout(timer);
                reject(
                  new Error(
                    `WS failed: ${String(event)} upstream=${seen.length}`,
                  ),
                );
              };
              socket.onmessage = (event) => {
                clearTimeout(timer);
                expect(event.data).toBe("hmr-ready");
                resolve();
              };
            });
            expect(seen[1].get("cookie")).toBe("app=keep");
            expect(seen[1].get("x-frames-token")).toBeNull();
            expect(seen[1].get("authorization")).toBe("Bearer app");
            // Invalid upgrade is denied without creating an upstream connection.
            expect(
              (
                await fetch(`${origin}/ws`, {
                  headers: { upgrade: "websocket" },
                })
              ).status,
            ).toBe(401);
            expect(seen.length).toBe(2);
          });
        }),
      ).pipe(Effect.provide(BunProxyLive)),
    );
    await expect(fetch(origin)).rejects.toThrow();
  } finally {
    socket?.close();
    upstream.stop(true);
  }
});

test("loopback mode rejects rebinding hosts even with an unconfigured credential", async () => {
  const local = parseConnectionConfig();
  for (const host of ["localhost", "127.0.0.1", "127.2.3.4", "[::1]"])
    expect(
      await authorizeRequest(new Request(`http://${host}/`), local),
    ).toBeUndefined();
  for (const host of ["attacker.test", "127.0.0.1.attacker.test"])
    expect(
      (
        await authorizeRequest(
          new Request(`http://${host}/`, {
            headers: { "x-frames-token": "unconfigured" },
          }),
          local,
        )
      )?.status,
    ).toBe(403);
});
