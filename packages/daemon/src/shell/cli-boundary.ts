import { Data } from "effect";
import type { ConnectionConfig } from "../core/connection-policy";
import type { Mode } from "../core/delivery";
import type { Origin } from "../core/proxy-policy";
import { parseConnectionConfig } from "./connection-boundary";
import { parseOrigin } from "./proxy-boundary";

export class CliInputError extends Data.TaggedError("CliInputError")<{
  readonly reason: string;
}> {
  override get message() {
    return this.reason;
  }
}
export type CliCommand =
  | { readonly tag: "version" }
  | { readonly tag: "mcp"; readonly daemon: Origin; readonly token?: string }
  | {
      readonly tag: "send";
      readonly daemon: Origin;
      readonly token?: string;
      readonly mode: Mode;
    }
  | {
      readonly tag: "proxy";
      readonly upstream: Origin;
      readonly connection?: ConnectionConfig;
    };
export function parseCli(
  args: readonly string[],
  mode: string | undefined,
  token?: string,
): CliCommand {
  if (args.length === 1 && args[0] === "version") return { tag: "version" };
  if (args[0] === "mcp" || args[0] === "send") {
    try {
      const daemon = parseOrigin(args[1]);
      const access = parseConnectionConfig(undefined, undefined, token).access;
      const credential = access.tag === "token" ? access.secret : undefined;
      if (args[0] === "mcp" && args.length === 2)
        return { tag: "mcp", daemon, token: credential };
      if (args[0] === "send") {
        if (args.length === 2)
          return {
            tag: "send",
            daemon,
            token: credential,
            mode: { tag: "preview" },
          };
        const [program, ...rest] = args.slice(3);
        if (
          args[2] === "--" &&
          program &&
          !args.slice(3).some((value) => value.includes("\0"))
        )
          return {
            tag: "send",
            daemon,
            token: credential,
            mode: { tag: "agent", argv: [program, ...rest] },
          };
      }
    } catch {
      /* Report a fixed usage message without reflecting credentials. */
    }
    throw new CliInputError({
      reason:
        "Usage: frames mcp <daemon-origin> | frames send <daemon-origin> [-- command args...] (FRAMES_TOKEN via environment)",
    });
  }
  if (args.length >= 2 && args[0] === "proxy") {
    if (mode === "production")
      throw new CliInputError({
        reason: "frames proxy is dev-only; NODE_ENV=production is unsupported",
      });
    try {
      const upstream = parseOrigin(args[1]);
      let host: string | undefined;
      let port: number | undefined;
      const seen = new Set<string>();
      for (let index = 2; index < args.length; index += 2) {
        const flag = args[index];
        const value = args[index + 1];
        if (
          (flag !== "--host" && flag !== "--port") ||
          value === undefined ||
          seen.has(flag)
        )
          throw new Error("Invalid option");
        seen.add(flag);
        if (flag === "--host") host = value;
        else {
          if (!/^\d+$/.test(value)) throw new Error("Invalid port");
          port = Number(value);
        }
      }
      const connection = parseConnectionConfig(host, port, token);
      return {
        tag: "proxy",
        upstream,
        ...(args.length > 2 || token !== undefined ? { connection } : {}),
      };
    } catch {
      throw new CliInputError({
        reason:
          "Expected an HTTP(S) origin and valid --host <IP> / --port <0-65535>; non-loopback binding requires FRAMES_TOKEN (32-256 URL-safe characters)",
      });
    }
  }
  throw new CliInputError({
    reason:
      "Usage: frames version | frames proxy <url> [--host <IP>] [--port <port>] | frames mcp <daemon-origin> | frames send <daemon-origin> [-- command args...]",
  });
}
