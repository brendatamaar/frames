import { randomBytes } from "node:crypto";
import {
  McpApplyInput,
  McpGetInput,
  McpListInput,
  McpReplyInput,
} from "@frames/protocol/schema";
import type {
  AnnotationComment,
  CreateAnnotationInput,
  McpListInput as ListInput,
} from "@frames/protocol/types";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { Context, Data, Effect, Layer, Schema } from "effect";
import { version } from "../../package.json";
import { type Input, type Reply, replyId } from "../core/agent";
import { type AgentResult, AgentStore } from "./agent-store";
export class McpInputError extends Data.TaggedError("McpInputError")<{
  readonly reason: string;
}> {}
export class AgentMetadata extends Context.Service<
  AgentMetadata,
  { readonly reply: (comment: AnnotationComment) => Effect.Effect<Reply> }
>()("frames/AgentMetadata") {}
export const AgentMetadataLive = Layer.succeed(AgentMetadata, {
  reply: (comment) =>
    Effect.sync(() => ({
      id: replyId(`reply_${randomBytes(16).toString("hex")}`),
      comment,
      createdAt: new Date().toISOString(),
    })),
});
export type Operation =
  | { readonly tag: "List"; readonly status: NonNullable<ListInput["status"]> }
  | { readonly tag: "Get" | "Apply"; readonly id: CreateAnnotationInput["id"] }
  | {
      readonly tag: "Reply";
      readonly id: CreateAnnotationInput["id"];
      readonly comment: AnnotationComment;
    };
export function parseMcpOperation(name: string, args: unknown): Operation {
  const options = { onExcessProperty: "error" as const };
  switch (name) {
    case "list_annotations": {
      const value = Schema.decodeUnknownSync(McpListInput, options)(args ?? {});
      return { tag: "List", status: value.status ?? "pending" };
    }
    case "get_annotation":
      return {
        tag: "Get",
        ...Schema.decodeUnknownSync(McpGetInput, options)(args),
      };
    case "mark_applied":
      return {
        tag: "Apply",
        ...Schema.decodeUnknownSync(McpApplyInput, options)(args),
      };
    case "reply":
      return {
        tag: "Reply",
        ...Schema.decodeUnknownSync(McpReplyInput, options)(args),
      };
  }
  throw new McpInputError({ reason: "Unknown Frames tool" });
}
function inputSchema(schema: Schema.Constraint): Tool["inputSchema"] {
  const document = Schema.toJsonSchemaDocument(schema);
  if (document.schema.type !== "object")
    throw new Error("MCP input must be an object Schema");
  return { ...document.schema, type: "object" };
}
export const tools: Tool[] = [
  {
    name: "list_annotations",
    description:
      "List annotation JSON in queue order. Defaults to pending; status can also be sent, applied, resolved or all.",
    inputSchema: inputSchema(McpListInput),
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_annotation",
    description:
      "Get full annotation context and its cropped PNG screenshot by ID.",
    inputSchema: inputSchema(McpGetInput),
    annotations: { readOnlyHint: true },
  },
  {
    name: "mark_applied",
    description:
      "Mark an annotation applied after editing the real application code. Repeated calls do not downgrade resolved annotations.",
    inputSchema: inputSchema(McpApplyInput),
    annotations: { idempotentHint: true },
  },
  {
    name: "reply",
    description:
      "Append a reply to an annotation at any status. Do not retry automatically after an unknown outcome; inspect current replies first.",
    inputSchema: inputSchema(McpReplyInput),
  },
];
export type ToolHandler = (
  name: string,
  args: unknown,
  signal?: AbortSignal,
) => Promise<CallToolResult>;
const toolError = (reason: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: reason }],
});
function resultContent(result: AgentResult): CallToolResult {
  const structuredContent =
    result.tag === "many"
      ? { annotations: result.annotations }
      : { annotation: result.annotation };
  const content: CallToolResult["content"] = [
    { type: "text", text: JSON.stringify(structuredContent) },
  ];
  if (result.tag === "context")
    content.push({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(result.png).toString("base64"),
    });
  return { content, structuredContent };
}
export const localToolHandler = Effect.gen(function* () {
  const store = yield* AgentStore,
    metadata = yield* AgentMetadata;
  return ((name, args, signal) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const operation = yield* Effect.try({
          try: () => parseMcpOperation(name, args),
          catch: () =>
            new McpInputError({
              reason: "Invalid Frames tool name or arguments",
            }),
        });
        const input: Input =
          operation.tag === "Reply"
            ? {
                tag: "Reply",
                id: operation.id,
                reply: yield* metadata.reply(operation.comment),
              }
            : operation;
        return resultContent(yield* store.execute(input));
      }).pipe(
        Effect.catchTag("McpInputError", (error) =>
          Effect.succeed(toolError(error.reason)),
        ),
        Effect.catchTag("StoreError", (error) =>
          Effect.succeed(toolError(error.reason)),
        ),
      ),
      { signal },
    ).catch((error: unknown) => {
      if (signal?.aborted) return toolError("Tool call cancelled");
      throw error;
    })) satisfies ToolHandler;
});
export function makeMcpServer(call: ToolHandler) {
  // The low-level SDK API accepts canonical Effect-exported JSON Schemas directly.
  const server = new Server(
    { name: "frames", version },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
    try {
      parseMcpOperation(request.params.name, request.params.arguments);
    } catch {
      return toolError("Invalid Frames tool name or arguments");
    }
    return call(request.params.name, request.params.arguments, extra.signal);
  });
  return server;
}
