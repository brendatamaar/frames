import type {
  Annotation,
  AnnotationComment,
  McpListInput,
} from "@frames/protocol/types";
import { type AnnotationId, type Item, pending } from "./queue";
export type ReplyId = string & { readonly __replyId: unique symbol };
export function replyId(value: string): ReplyId {
  if (!/^reply_[a-f0-9]{32}$/.test(value)) throw new Error("Invalid reply ID");
  return value as ReplyId;
}
export interface Reply {
  readonly id: ReplyId;
  readonly comment: AnnotationComment;
  readonly createdAt: string;
}
export interface State {
  readonly tag: "ready";
  readonly annotations: readonly Item[];
  readonly order: readonly AnnotationId[];
}
export type Input =
  | {
      readonly tag: "List";
      readonly status: NonNullable<McpListInput["status"]>;
    }
  | { readonly tag: "Get"; readonly id: AnnotationId }
  | { readonly tag: "Apply"; readonly id: AnnotationId }
  | { readonly tag: "Reply"; readonly id: AnnotationId; readonly reply: Reply };
export type Command =
  | { readonly tag: "ReturnMany"; readonly annotations: readonly Annotation[] }
  | { readonly tag: "ReturnContext"; readonly annotation: Annotation }
  | { readonly tag: "ReturnAnnotation"; readonly annotation: Annotation }
  | { readonly tag: "WriteAnnotation"; readonly annotation: Annotation }
  | { readonly tag: "Reject"; readonly reason: string };
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  if (input.tag === "List") {
    const annotations =
      input.status === "pending"
        ? pending(state)
        : state.annotations
            .filter(
              (item) => input.status === "all" || item.status === input.status,
            )
            .sort((a, b) => {
              const left = `${a.createdAt}:${a.id}`,
                right = `${b.createdAt}:${b.id}`;
              return left < right ? -1 : left > right ? 1 : 0;
            });
    return [state, [{ tag: "ReturnMany", annotations }]];
  }
  const annotation = state.annotations.find((item) => item.id === input.id);
  if (!annotation)
    return [state, [{ tag: "Reject", reason: "Annotation no longer exists" }]];
  switch (input.tag) {
    case "Get":
      return [state, [{ tag: "ReturnContext", annotation }]];
    case "Apply":
      return [
        state,
        [
          {
            tag:
              annotation.status === "applied" ||
              annotation.status === "resolved"
                ? "ReturnAnnotation"
                : "WriteAnnotation",
            annotation:
              annotation.status === "pending" || annotation.status === "sent"
                ? { ...annotation, status: "applied" }
                : annotation,
          },
        ],
      ];
    case "Reply":
      return [
        state,
        [
          annotation.replies.some((reply) => reply.id === input.reply.id)
            ? { tag: "ReturnAnnotation", annotation }
            : {
                tag: "WriteAnnotation",
                annotation: {
                  ...annotation,
                  replies: [...annotation.replies, input.reply],
                },
              },
        ],
      ];
  }
}
export function run(state: State, inputs: readonly Input[]) {
  return inputs.reduce<readonly [State, readonly Command[]]>(
    ([current, commands], input) => {
      const [next, emitted] = step(current, input);
      return [next, [...commands, ...emitted]];
    },
    [state, []],
  );
}
