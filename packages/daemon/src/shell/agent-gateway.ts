import {
  McpAnnotationResult,
  McpGetInput,
  McpListResult,
} from "@frames/protocol/schema";
import type { Annotation } from "@frames/protocol/types";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  CallToolResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Context, Data, Effect, Layer, Schema, type Scope } from "effect";
import { version } from "../../package.json";
import type { Origin } from "../core/proxy-policy";
import { parsePng } from "./annotation-boundary";
export class GatewayError extends Data.TaggedError("GatewayError")<{
  readonly reason: string;
}> {}
export interface AgentContext {
  readonly annotation: Annotation;
  readonly png: Uint8Array<ArrayBuffer>;
}
export interface GatewayConnection {
  readonly call: (
    name: string,
    args: unknown,
    signal?: AbortSignal,
  ) => Promise<CallToolResult>;
  readonly sent: (ids: readonly string[]) => Effect.Effect<void, GatewayError>;
  readonly list: Effect.Effect<readonly Annotation[], GatewayError>;
  readonly get: (id: string) => Effect.Effect<AgentContext, GatewayError>;
}
export class AgentGateway extends Context.Service<
  AgentGateway,
  {
    readonly connect: (
      origin: Origin,
      token?: string,
    ) => Effect.Effect<GatewayConnection, GatewayError, Scope.Scope>;
  }
>()("frames/AgentGateway") {}
function structured(result: CallToolResult): unknown {
  if (result.isError) throw new Error("Frames tool returned an error");
  if (result.structuredContent) return result.structuredContent;
  const text = result.content.find((item) => item.type === "text");
  if (text?.type !== "text") throw new Error("Missing tool JSON");
  return JSON.parse(text.text);
}
export const AgentGatewayLive = Layer.succeed(AgentGateway, {
  connect: (origin, token) =>
    Effect.gen(function* () {
      const client = yield* Effect.acquireRelease(
        Effect.sync(() => new Client({ name: "frames-client", version })),
        (client) => Effect.promise(() => client.close()),
      );
      const transport = new StreamableHTTPClientTransport(
        new URL("/__frames/mcp", origin),
        {
          requestInit: {
            headers: token ? { "x-frames-token": token } : {},
            redirect: "error",
          },
          reconnectionOptions: {
            maxRetries: 0,
            maxReconnectionDelay: 1000,
            initialReconnectionDelay: 1000,
            reconnectionDelayGrowFactor: 1,
          },
        },
      );
      yield* Effect.tryPromise({
        try: () => client.connect(transport, { timeout: 10000 }),
        catch: () =>
          new GatewayError({
            reason:
              "Could not connect to Frames daemon; check the origin and FRAMES_TOKEN",
          }),
      });
      const call = async (
        name: string,
        args: unknown,
        signal?: AbortSignal,
      ): Promise<CallToolResult> => {
        const request = CallToolRequestSchema.parse({
          method: "tools/call",
          params: { name, arguments: args ?? {} },
        });
        return CallToolResultSchema.parse(
          await client.callTool(request.params, CallToolResultSchema, {
            signal,
            timeout: 30000,
          }),
        );
      };
      return {
        call,
        sent: (ids) =>
          Effect.tryPromise({
            try: async (signal) => {
              const response = await fetch(
                new URL("/__frames/status", origin),
                {
                  method: "POST",
                  redirect: "error",
                  headers: {
                    "content-type": "application/json",
                    ...(token ? { "x-frames-token": token } : {}),
                  },
                  body: JSON.stringify({ ids }),
                  signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
                },
              );
              if (response.status !== 204)
                throw new Error("Status update rejected");
            },
            catch: () =>
              new GatewayError({
                reason:
                  "Prompt was handed to the agent, but sent status could not be confirmed; inspect the queue before retrying",
              }),
          }),
        list: Effect.tryPromise({
          try: async () =>
            Schema.decodeUnknownSync(McpListResult)(
              structured(await call("list_annotations", { status: "pending" })),
            ).annotations,
          catch: () =>
            new GatewayError({
              reason: "Could not read pending annotations from the daemon",
            }),
        }),
        get: (id: string) =>
          Effect.tryPromise({
            try: async () => {
              const args = Schema.decodeUnknownSync(McpGetInput)({ id });
              const result = await call("get_annotation", args);
              const { annotation } = Schema.decodeUnknownSync(
                McpAnnotationResult,
              )(structured(result));
              if (annotation.id !== id)
                throw new Error("Unexpected annotation ID");
              const image = result.content.find(
                (item) =>
                  item.type === "image" && item.mimeType === "image/png",
              );
              if (image?.type !== "image")
                throw new Error("Missing screenshot");
              return {
                annotation,
                png: parsePng(`data:image/png;base64,${image.data}`),
              };
            },
            catch: () =>
              new GatewayError({
                reason:
                  "Could not read complete annotation context from the daemon",
              }),
          }),
      } satisfies GatewayConnection;
    }),
});
