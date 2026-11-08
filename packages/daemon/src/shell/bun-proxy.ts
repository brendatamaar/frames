import type { ServerWebSocket, WebSocketOptions } from "bun";
import { Effect, Layer } from "effect";
import { type Header, step } from "../core/proxy-policy";
import { authorizeRequest } from "./connection-auth";
import {
  authCookie,
  parseConnectionConfig,
  sanitizeCredentials,
} from "./connection-boundary";
import { parseOrigin, parseProtocols } from "./proxy-boundary";
import {
  type ProxyOptions,
  ProxyService,
  ProxyStartError,
  ProxyUpstreamError,
} from "./proxy-service";
import type { QueueConnection } from "./queue-socket";

type SocketData =
  | Bridge
  | { readonly tag: "queue"; connection?: QueueConnection };
type Bridge = {
  readonly tag: "bridge";
  upstream: WebSocket;
  downstream?: ServerWebSocket<SocketData>;
  pending: (string | Uint8Array)[];
  pendingBytes: number;
};
const marker = "<script data-frames-spike>window.__framesSpike=true</script>";
const timeoutMs = 10_000;
// lib.dom masks Bun's documented options overload (bun-types/globals.d.ts).
const ClientWebSocket = WebSocket as unknown as {
  new (url: string, options: WebSocketOptions): WebSocket;
};

function headersOf(headers: Headers): Header[] {
  return [...headers]
    .filter(([key]) => key !== "set-cookie")
    .concat(
      headers
        .getSetCookie()
        .filter((cookie) => cookie.split("=", 1)[0].trim() !== authCookie)
        .map((cookie): [string, string] => ["set-cookie", cookie]),
    );
}
function toHeaders(pairs: readonly Header[]) {
  const headers = new Headers();
  for (const [key, value] of pairs) headers.append(key, value);
  return headers;
}

function openProxy(options: ProxyOptions) {
  const upstream = parseOrigin(options.upstream);
  const connection = parseConnectionConfig(
    options.host,
    options.port,
    options.token,
  );
  const reachableHost =
    connection.host === "0.0.0.0"
      ? "127.0.0.1"
      : connection.host === "::"
        ? "::1"
        : connection.host;
  const urlHost = reachableHost.includes(":")
    ? `[${reachableHost}]`
    : reachableHost;
  const abort = new AbortController();
  const bridges = new Set<Bridge>();
  const queueConnections = new Set<QueueConnection>();
  const closeBridge = (bridge: Bridge) => {
    bridge.upstream.close();
    bridge.downstream?.close(1001, "Proxy connection closed");
    bridges.delete(bridge);
  };
  const server = Bun.serve<SocketData>({
    hostname: connection.host,
    port: connection.port,
    idleTimeout: 30,
    async fetch(request, listener) {
      const denied = await authorizeRequest(request, connection);
      if (denied) return denied;
      const incoming = new URL(request.url);
      if (options.queue && incoming.pathname === "/__frames/queue") {
        if (request.headers.get("origin") !== incoming.origin)
          return new Response("Forbidden origin", { status: 403 });
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
          return new Response("WebSocket required", { status: 426 });
        if (listener.upgrade(request, { data: { tag: "queue" } })) return;
        return new Response("Invalid WebSocket upgrade", { status: 400 });
      }
      const shotId = incoming.pathname.match(
        /^\/__frames\/shots\/(ann_[a-f0-9]{32})\.png$/,
      )?.[1];
      if (options.queue && shotId)
        return options.queue.shot(
          new Request(request, {
            signal: AbortSignal.any([request.signal, abort.signal]),
          }),
          shotId,
        );

      if (
        incoming.pathname === "/__frames/annotations" &&
        options.annotationHandler
      )
        return options.annotationHandler(
          new Request(request, {
            signal: AbortSignal.any([request.signal, abort.signal]),
          }),
          `http://${urlHost}:${listener.port}`,
        );

      if (options.canvasAssets && incoming.pathname === "/__frames/canvas")
        return new Response(null, {
          status: 308,
          headers: { location: "/__frames/canvas/" },
        });
      const canvasAsset = options.canvasAssets?.get(incoming.pathname);
      if (canvasAsset) {
        if (request.method !== "GET" && request.method !== "HEAD")
          return new Response("Method not allowed", {
            status: 405,
            headers: { allow: "GET, HEAD" },
          });
        return new Response(
          request.method === "HEAD" ? null : canvasAsset.bytes,
          {
            headers: {
              "content-type": canvasAsset.contentType,
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          },
        );
      }

      if (
        options.inspectorScript !== undefined &&
        incoming.pathname.startsWith("/__frames/")
      ) {
        if (incoming.pathname !== "/__frames/inspector.js")
          return new Response("Not found", { status: 404 });
        if (request.method !== "GET" && request.method !== "HEAD")
          return new Response("Method not allowed", {
            status: 405,
            headers: { allow: "GET, HEAD" },
          });
        return new Response(
          request.method === "HEAD" ? null : options.inspectorScript,
          {
            headers: {
              "content-type": "text/javascript; charset=utf-8",
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            },
          },
        );
      }
      const target = new URL(upstream);
      target.pathname = incoming.pathname;
      target.search = incoming.search;
      try {
        if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
          let protocols: readonly string[];
          try {
            protocols = parseProtocols(
              request.headers.get("sec-websocket-protocol"),
            );
          } catch {
            return new Response("Invalid WebSocket protocols", { status: 400 });
          }
          const command = step(
            { tag: "ready" },
            { tag: "UpgradeRequest", protocols },
          )[1][0];
          if (command.tag !== "BridgeWebSocket")
            throw new Error("Invalid upgrade command");
          target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
          // Bun's client extension forwards headers required by authenticated dev servers.
          const headers = sanitizeCredentials(request.headers);
          for (const key of [
            "host",
            "connection",
            "upgrade",
            "sec-websocket-key",
            "sec-websocket-version",
            "sec-websocket-protocol",
            "sec-websocket-extensions",
          ])
            headers.delete(key);
          const socket = new ClientWebSocket(target.href, {
            protocols: [...command.protocols],
            headers,
          });
          socket.binaryType = "arraybuffer";
          const bridge: Bridge = {
            tag: "bridge",
            upstream: socket,
            pending: [],
            pendingBytes: 0,
          };
          bridges.add(bridge);
          socket.addEventListener(
            "message",
            (event: MessageEvent<string | ArrayBuffer>) => {
              const data =
                typeof event.data === "string"
                  ? event.data
                  : new Uint8Array(event.data);
              if (bridge.downstream) {
                if (bridge.downstream.send(data) === -1) closeBridge(bridge);
              } else {
                bridge.pendingBytes +=
                  typeof data === "string"
                    ? new TextEncoder().encode(data).length
                    : data.byteLength;
                if (bridge.pendingBytes > 1024 * 1024) closeBridge(bridge);
                else bridge.pending.push(data);
              }
            },
          );
          socket.addEventListener("close", () => closeBridge(bridge), {
            once: true,
          });
          socket.addEventListener("error", () => closeBridge(bridge), {
            once: true,
          });
          try {
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => {
                cleanup();
                reject(new Error("WebSocket handshake timeout"));
              }, timeoutMs);
              const opened = () => {
                cleanup();
                resolve();
              };
              const failed = () => {
                cleanup();
                reject(new Error("WebSocket handshake failed"));
              };
              const cleanup = () => {
                clearTimeout(timer);
                socket.removeEventListener("open", opened);
                socket.removeEventListener("error", failed);
                socket.removeEventListener("close", failed);
                abort.signal.removeEventListener("abort", failed);
              };
              socket.addEventListener("open", opened, { once: true });
              socket.addEventListener("error", failed, { once: true });
              socket.addEventListener("close", failed, { once: true });
              abort.signal.addEventListener("abort", failed, { once: true });
              if (abort.signal.aborted) failed();
            });
            if (socket.protocol && !protocols.includes(socket.protocol))
              throw new Error("Unexpected WebSocket protocol");
            if (
              listener.upgrade(request, {
                data: bridge,
                headers: socket.protocol
                  ? { "sec-websocket-protocol": socket.protocol }
                  : {},
              })
            )
              return;
            closeBridge(bridge);
            return new Response("Invalid WebSocket upgrade", { status: 400 });
          } catch (error) {
            closeBridge(bridge);
            throw error;
          }
        }
        const command = step(
          { tag: "ready" },
          {
            tag: "HttpRequest",
            headers: headersOf(sanitizeCredentials(request.headers)),
          },
        )[1][0];
        if (command.tag !== "ForwardHttp")
          throw new Error("Invalid request command");
        const signal = AbortSignal.any([
          abort.signal,
          request.signal,
          AbortSignal.timeout(timeoutMs),
        ]);
        const response = await fetch(target, {
          method: request.method,
          headers: toHeaders(command.headers),
          body: request.body,
          redirect: "manual",
          // Explicit raw bytes: decode HTML ourselves; preserve non-HTML encoding.
          decompress: false,
          signal,
        });
        const plan = step(
          { tag: "ready" },
          {
            tag: "HttpResponse",
            headers: headersOf(response.headers),
            status: response.status,
            head: request.method === "HEAD",
            upstream,
            proxy: parseOrigin(incoming.origin),
          },
        )[1][0];
        if (plan.tag !== "InjectHtml" && plan.tag !== "StreamBody")
          throw new Error("Invalid response command");
        const headers = toHeaders(plan.headers);
        if (plan.tag === "StreamBody")
          return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers,
          });
        let bytes = new Uint8Array(await response.arrayBuffer());
        const encodings = (
          response.headers.get("content-encoding") ?? "identity"
        )
          .split(",")
          .map((value) => value.trim().toLowerCase())
          .reverse();
        for (const encoding of encodings) {
          if (encoding === "gzip") bytes = Bun.gunzipSync(bytes);
          else if (encoding === "deflate") {
            const { inflateSync } = await import("node:zlib");
            bytes = new Uint8Array(inflateSync(bytes));
          } else if (encoding === "br") {
            const { brotliDecompressSync } = await import("node:zlib");
            bytes = new Uint8Array(brotliDecompressSync(bytes));
          } else if (encoding !== "identity")
            throw new Error("Unsupported HTML encoding");
        }
        const html = new TextDecoder().decode(bytes);
        const injection =
          options.inspectorScript === undefined
            ? marker
            : '<script defer src="/__frames/inspector.js" data-frames-inspector></script>';
        const injected = /<\/head\s*>/i.test(html)
          ? html.replace(/<\/head\s*>/i, `${injection}</head>`)
          : injection + html;
        return new Response(injected, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch {
        const error = new ProxyUpstreamError({
          reason: "Upstream request failed",
        });
        return new Response(error.reason, { status: 502 });
      }
    },
    websocket: {
      open(socket) {
        if (socket.data.tag === "queue") {
          if (!options.queue) throw new Error("Queue endpoint missing");
          const connection = options.queue.connect((message) => {
            if (
              socket.readyState === WebSocket.OPEN &&
              socket.send(message) === -1
            )
              socket.close(1013, "Queue backpressure");
          });
          socket.data.connection = connection;
          queueConnections.add(connection);
          return;
        }
        const bridge = socket.data;
        bridge.downstream = socket;
        for (const message of bridge.pending)
          if (socket.send(message) === -1) {
            closeBridge(bridge);
            break;
          }
        bridge.pending = [];
        bridge.pendingBytes = 0;
      },
      message(socket, message) {
        if (socket.data.tag === "queue") {
          const connection = socket.data.connection;
          if (!connection) throw new Error("Queue connection not acquired");
          void connection.receive(message).catch((error: unknown) => {
            socket.close(1011, "Queue failed");
            queueMicrotask(() => {
              throw error;
            });
          });
          return;
        }
        if (socket.data.upstream.readyState !== WebSocket.OPEN)
          closeBridge(socket.data);
        else if (typeof message === "string")
          socket.data.upstream.send(message);
        else socket.data.upstream.send(new Uint8Array(message));
      },
      close(socket) {
        if (socket.data.tag === "queue") {
          const connection = socket.data.connection;
          if (connection) {
            queueConnections.delete(connection);
            void connection.dispose().catch((error: unknown) => {
              queueMicrotask(() => {
                throw error;
              });
            });
          }
          return;
        }
        closeBridge(socket.data);
      },
    },
  });
  return {
    origin: parseOrigin(`http://${urlHost}:${server.port}`),
    close: async () => {
      abort.abort();
      const closing = [...queueConnections].map((connection) =>
        connection.dispose(),
      );
      for (const bridge of bridges) closeBridge(bridge);
      server.stop(true);
      await Promise.all(closing);
    },
  };
}

export const BunProxyLive = Layer.succeed(ProxyService, {
  start: (options) =>
    Effect.acquireRelease(
      Effect.try({
        try: () => openProxy(options),
        catch: () =>
          new ProxyStartError({
            reason:
              "Could not start proxy: check upstream origin and local port",
          }),
      }),
      (handle) => Effect.promise(handle.close),
    ),
});
