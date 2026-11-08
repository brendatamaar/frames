import { Data } from "effect";
import type { ConnectionConfig } from "../core/connection-policy";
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
      "Usage: frames version | frames proxy <url> [--host <IP>] [--port <port>]",
  });
}
