import type {
  Annotation,
  AnnotationComment,
  CreateAnnotationInput,
  PendingAnnotation,
} from "@frames/protocol/types";
export type AnnotationId = CreateAnnotationInput["id"];
export type Item = Annotation & { readonly id: AnnotationId };
export interface State {
  readonly tag: "ready";
  readonly annotations: readonly Item[];
  readonly order: readonly AnnotationId[];
}
export type Input =
  | { readonly tag: "Refresh" }
  | {
      readonly tag: "ChangeComment";
      readonly id: AnnotationId;
      readonly comment: AnnotationComment;
    }
  | { readonly tag: "Discard"; readonly id: AnnotationId }
  | { readonly tag: "Order"; readonly ids: readonly AnnotationId[] };
export type Command =
  | {
      readonly tag: "Snapshot";
      readonly annotations: readonly PendingAnnotation[];
    }
  | { readonly tag: "WriteAnnotation"; readonly annotation: Item }
  | { readonly tag: "DeleteAnnotation"; readonly annotation: Item }
  | { readonly tag: "WriteOrder"; readonly ids: readonly AnnotationId[] }
  | { readonly tag: "Reject"; readonly reason: string };
export function pending(state: State): readonly PendingAnnotation[] {
  const positions = new Map(state.order.map((id, index) => [id, index]));
  return state.annotations
    .filter(
      (annotation): annotation is Item & { readonly status: "pending" } =>
        annotation.status === "pending",
    )
    .sort((a, b) => {
      const left = positions.get(a.id),
        right = positions.get(b.id);
      if (left !== undefined || right !== undefined)
        return (left ?? Infinity) - (right ?? Infinity);
      const leftKey = `${a.createdAt}:${a.id}`,
        rightKey = `${b.createdAt}:${b.id}`;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
}
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  const snapshot: Command = { tag: "Snapshot", annotations: pending(state) };
  switch (input.tag) {
    case "Refresh":
      return [state, [snapshot]];
    case "ChangeComment":
    case "Discard": {
      const annotation = state.annotations.find((item) => item.id === input.id);
      if (!annotation)
        return input.tag === "Discard"
          ? [state, [snapshot]]
          : [state, [{ tag: "Reject", reason: "Annotation no longer exists" }]];
      if (annotation.status !== "pending")
        return [
          state,
          [
            {
              tag: "Reject",
              reason: "Only pending annotations can be changed",
            },
          ],
        ];
      if (input.tag === "Discard")
        return [state, [{ tag: "DeleteAnnotation", annotation }]];
      return [
        state,
        [
          annotation.comment === input.comment
            ? snapshot
            : {
                tag: "WriteAnnotation",
                annotation: { ...annotation, comment: input.comment },
              },
        ],
      ];
    }
    case "Order": {
      const current = pending(state);
      if (
        input.ids.length !== current.length ||
        new Set(input.ids).size !== input.ids.length ||
        input.ids.some((id) => !current.some((item) => item.id === id))
      )
        return [
          state,
          [
            {
              tag: "Reject",
              reason: "Queue changed; refresh before reordering",
            },
          ],
        ];
      return [
        state,
        [
          input.ids.every((id, index) => current[index].id === id)
            ? snapshot
            : { tag: "WriteOrder", ids: input.ids },
        ],
      ];
    }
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
