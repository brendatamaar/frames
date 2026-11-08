import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type {
  BindHost,
  ConnectionConfig,
  Port,
  Token,
} from "../core/connection-policy";

export function isLoopbackHost(host: string): boolean {
  const value =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  return (
    value === "localhost" ||
    value === "::1" ||
    (isIP(value) === 4 && value.startsWith("127."))
  );
}
export const authCookie = "frames_access";
export function parseConnectionConfig(
  host: unknown = "127.0.0.1",
  port: unknown = 0,
  token?: unknown,
): ConnectionConfig {
  if (typeof host !== "string" || !isIP(host))
    throw new Error("Bind host must be a literal IP address");
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535
  )
    throw new Error("Port must be an integer from 0 to 65535");
  if (
    token !== undefined &&
    (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(token))
  )
    throw new Error(
      "FRAMES_TOKEN must contain 32 to 256 letters, digits, underscores or hyphens",
    );
  const loopback =
    host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
  if (!loopback && token === undefined)
    throw new Error("Non-loopback binding requires FRAMES_TOKEN");
  return {
    host: host as BindHost,
    port: port as Port,
    access:
      token === undefined
        ? { tag: "local" }
        : { tag: "token", secret: token as Token },
  };
}
export function credentialMatches(
  candidate: string | null,
  token: Token,
): boolean {
  if (candidate === null || candidate.length > 256) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(candidate), digest(token));
}
export function readCredential(headers: Headers): string | null {
  const header = headers.get("x-frames-token");
  if (header !== null) return header;
  const cookies = (headers.get("cookie") ?? "")
    .split(";")
    .map((item) => item.trim())
    .filter((item) => item.startsWith(`${authCookie}=`));
  return cookies.length === 1 ? cookies[0].slice(authCookie.length + 1) : null;
}
export function sanitizeCredentials(headers: Headers): Headers {
  const result = new Headers(headers);
  result.delete("x-frames-token");
  const cookies = (result.get("cookie") ?? "")
    .split(";")
    .map((item) => item.trim())
    .filter((item) => item && item.split("=", 1)[0] !== authCookie);
  if (cookies.length) result.set("cookie", cookies.join("; "));
  else result.delete("cookie");
  return result;
}
