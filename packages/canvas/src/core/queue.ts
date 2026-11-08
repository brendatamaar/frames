import type {
  Annotation,
  AnnotationComment,
  CreateAnnotationInput,
  PendingAnnotation,
  QueueRequest,
} from "@frames/protocol/types";
export type AnnotationId = CreateAnnotationInput["id"];
export type RequestId = QueueRequest["requestId"];
export type Attempt = number & { readonly __attempt: unique symbol };
export function attempt(value: number): Attempt {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid connection attempt");
  return value as Attempt;
}
function requestId(generation: Attempt, sequence: number): RequestId {
  if (!Number.isSafeInteger(sequence) || sequence < 0)
    throw new Error("Invalid queue request sequence");
  return `q_${generation}_${sequence}` as RequestId;
}
export type Operation =
  | { readonly tag: "Refresh" }
  | {
      readonly tag: "ChangeComment";
      readonly id: AnnotationId;
      readonly comment: AnnotationComment;
    }
  | { readonly tag: "Resolve"; readonly id: AnnotationId }
  | { readonly tag: "Discard"; readonly id: AnnotationId }
  | { readonly tag: "Order"; readonly ids: readonly AnnotationId[] };
interface Base {
  readonly attempt: Attempt;
  readonly sequence: number;
  readonly annotations: readonly PendingAnnotation[];
  readonly history: readonly Annotation[];
}
export type State = Base &
  (
    | { readonly tag: "idle" | "connecting" | "ready" | "disposed" }
    | { readonly tag: "loading" | "waiting"; readonly pending: RequestId }
    | { readonly tag: "rejected" | "offline"; readonly reason: string }
  );
export const initial: State = {
  tag: "idle",
  attempt: attempt(0),
  sequence: 0,
  annotations: [],
  history: [],
};
export type Input =
  | { readonly tag: "Start" }
  | { readonly tag: "Opened"; readonly attempt: Attempt }
  | {
      readonly tag: "Snapshot";
      readonly attempt: Attempt;
      readonly requestId: RequestId;
      readonly annotations: readonly PendingAnnotation[];
      readonly history?: readonly Annotation[];
    }
  | { readonly tag: "Changed"; readonly attempt: Attempt }
  | {
      readonly tag: "Error";
      readonly attempt: Attempt;
      readonly requestId?: RequestId;
      readonly reason: string;
    }
  | {
      readonly tag: "Closed";
      readonly attempt: Attempt;
      readonly reason: string;
    }
  | { readonly tag: "Reconnect"; readonly attempt: Attempt }
  | { readonly tag: "UserOperation"; readonly operation: Operation }
  | { readonly tag: "LocalError"; readonly reason: string }
  | { readonly tag: "Dispose" };
export type Command =
  | { readonly tag: "OpenSocket"; readonly attempt: Attempt }
  | {
      readonly tag: "Send";
      readonly requestId: RequestId;
      readonly operation: Operation;
    }
  | {
      readonly tag: "ScheduleReconnect";
      readonly attempt: Attempt;
      readonly after: number;
    }
  | { readonly tag: "CloseSocket" };
const send = (
  state: State,
  operation: Operation,
): readonly [RequestId, State, Command] => {
  const id = requestId(state.attempt, state.sequence);
  return [
    id,
    { ...state, sequence: state.sequence + 1 },
    { tag: "Send", requestId: id, operation },
  ];
};
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  if (state.tag === "disposed") return [state, []];
  if ("attempt" in input && input.attempt !== state.attempt) return [state, []];
  switch (input.tag) {
    case "Start":
    case "Reconnect":
      if (
        (input.tag === "Start" && state.tag === "idle") ||
        (input.tag === "Reconnect" && state.tag === "offline")
      ) {
        const nextAttempt = attempt(state.attempt + 1);
        return [
          {
            tag: "connecting",
            attempt: nextAttempt,
            sequence: 0,
            annotations: state.annotations,
            history: state.history,
          },
          [{ tag: "OpenSocket", attempt: nextAttempt }],
        ];
      }
      break;
    case "Opened":
      if (state.tag === "connecting") {
        const [id, next, command] = send(state, { tag: "Refresh" });
        return [{ ...next, tag: "loading", pending: id }, [command]];
      }
      break;
    case "Snapshot":
      if (state.tag === "loading" || state.tag === "waiting")
        return state.pending === input.requestId
          ? [
              {
                tag: "ready",
                attempt: state.attempt,
                sequence: state.sequence,
                annotations: input.annotations,
                history: input.history ?? [],
              },
              [],
            ]
          : [state, []];
      if (state.tag === "ready" || state.tag === "rejected")
        return [
          {
            tag: "ready",
            attempt: state.attempt,
            sequence: state.sequence,
            annotations: input.annotations,
            history: input.history ?? [],
          },
          [],
        ];
      break;
    case "Changed":
      if (["loading", "ready", "waiting", "rejected"].includes(state.tag)) {
        const [, next, command] = send(state, { tag: "Refresh" });
        return [next, [command]];
      }
      break;
    case "UserOperation":
      if (state.tag === "ready" || state.tag === "rejected") {
        const [id, next, command] = send(state, input.operation);
        return [{ ...next, tag: "waiting", pending: id }, [command]];
      }
      break;
    case "LocalError":
      if (state.tag === "ready" || state.tag === "rejected")
        return [
          {
            tag: "rejected",
            attempt: state.attempt,
            sequence: state.sequence,
            annotations: state.annotations,
            history: state.history,
            reason: input.reason,
          },
          [],
        ];
      break;
    case "Error":
      if (
        (state.tag === "loading" || state.tag === "waiting") &&
        input.requestId !== undefined &&
        input.requestId !== state.pending
      )
        break;
      if (["loading", "ready", "waiting", "rejected"].includes(state.tag))
        return [
          {
            tag: "rejected",
            attempt: state.attempt,
            sequence: state.sequence,
            annotations: state.annotations,
            history: state.history,
            reason: input.reason,
          },
          [],
        ];
      break;
    case "Closed":
      if (
        ["connecting", "loading", "ready", "waiting", "rejected"].includes(
          state.tag,
        )
      )
        return [
          {
            tag: "offline",
            attempt: state.attempt,
            sequence: state.sequence,
            annotations: state.annotations,
            history: state.history,
            reason: input.reason,
          },
          [{ tag: "ScheduleReconnect", attempt: state.attempt, after: 1000 }],
        ];
      break;
    case "Dispose":
      return [
        {
          tag: "disposed",
          attempt: state.attempt,
          sequence: state.sequence,
          annotations: [],
          history: [],
        },
        [{ tag: "CloseSocket" }],
      ];
  }
  return [state, []];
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
