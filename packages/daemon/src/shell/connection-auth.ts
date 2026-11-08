import type { ConnectionConfig } from "../core/connection-policy";
import { step } from "../core/connection-policy";
import {
  authCookie,
  credentialMatches,
  isLoopbackHost,
  readCredential,
} from "./connection-boundary";

const login = `<!doctype html><html><head><title>Connect to Frames</title></head><body><h1>Connect to Frames</h1><form method="post" action="/__frames/auth"><label>Access token <input name="token" type="password" autocomplete="off" required maxlength="256"></label><button>Connect</button></form></body></html>`;
const privateHeaders = {
  "cache-control": "no-store",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
export async function authorizeRequest(
  request: Request,
  config: ConnectionConfig,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  if (config.access.tag === "local") {
    const allowed = step(
      { tag: "ready" },
      {
        tag: "Request",
        access: "local",
        hostAllowed: isLoopbackHost(url.hostname),
        credentialMatches: false,
        originAllowed: true,
      },
    )[1][0];
    return allowed.tag === "Forward"
      ? undefined
      : new Response("Forbidden host", {
          status: 403,
          headers: privateHeaders,
        });
  }
  const origin = request.headers.get("origin");
  if (url.pathname === "/__frames/auth") {
    if (request.method === "GET" || request.method === "HEAD")
      return new Response(request.method === "HEAD" ? null : login, {
        headers: {
          ...privateHeaders,
          "content-type": "text/html; charset=utf-8",
        },
      });
    if (request.method !== "POST")
      return new Response("Method not allowed", {
        status: 405,
        headers: { ...privateHeaders, allow: "GET, HEAD, POST" },
      });
    if (origin !== url.origin)
      return new Response("Forbidden origin", {
        status: 403,
        headers: privateHeaders,
      });
    if (
      request.headers.get("content-type")?.split(";", 1)[0] !==
      "application/x-www-form-urlencoded"
    )
      return new Response("Expected form", {
        status: 415,
        headers: privateHeaders,
      });
    // Read at most 1 KiB, even when no Content-Length was supplied.
    const reader = request.body?.getReader();
    let body = "";
    if (reader) {
      const decoder = new TextDecoder();
      let size = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > 1024) {
            await reader.cancel();
            return new Response("Form too large", {
              status: 413,
              headers: privateHeaders,
            });
          }
          body += decoder.decode(chunk.value, { stream: true });
        }
        body += decoder.decode();
      } catch {
        return new Response("Invalid form", {
          status: 400,
          headers: privateHeaders,
        });
      } finally {
        reader.releaseLock();
      }
    }
    const tokens = new URLSearchParams(body).getAll("token");
    if (
      tokens.length !== 1 ||
      !credentialMatches(tokens[0], config.access.secret)
    )
      return new Response("Invalid token", {
        status: 401,
        headers: privateHeaders,
      });
    return new Response(null, {
      status: 303,
      headers: {
        ...privateHeaders,
        location: "/",
        "set-cookie": `${authCookie}=${config.access.secret}; HttpOnly; SameSite=Strict; Path=/${url.protocol === "https:" ? "; Secure" : ""}`,
      },
    });
  }
  const command = step(
    { tag: "ready" },
    {
      tag: "Request",
      access: config.access.tag,
      credentialMatches: credentialMatches(
        readCredential(request.headers),
        config.access.secret,
      ),
      originAllowed: origin === null || origin === url.origin,
      hostAllowed: true,
    },
  )[1][0];
  if (command.tag === "RejectUnauthorized")
    return new Response(
      "Authentication required. Open /__frames/auth to connect.",
      {
        status: origin !== null && origin !== url.origin ? 403 : 401,
        headers: privateHeaders,
      },
    );
}
