import type { Annotation, CreateAnnotationInput } from "@frames/protocol/types";
export function annotationForDraft(draft: CreateAnnotationInput): Annotation {
  return {
    version: 1,
    id: draft.id,
    status: "pending",
    comment: draft.comment,
    route: draft.route,
    viewport: draft.viewport,
    target: draft.target,
    createdAt: draft.createdAt,
    replies: [],
    screenshot: `.frames/shots/${draft.id}.png`,
  };
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export type State = { readonly tag: "ready" };
export type Input = {
  readonly tag: "Propose";
  readonly annotation: Annotation;
  readonly existing?: Annotation;
  readonly sameImage: boolean;
};
export type Command =
  | { readonly tag: "Write" }
  | { readonly tag: "ReturnExisting" }
  | { readonly tag: "Conflict" };
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  return [
    state,
    [
      {
        tag:
          input.existing === undefined
            ? "Write"
            : canonical(input.existing) === canonical(input.annotation) &&
                input.sameImage
              ? "ReturnExisting"
              : "Conflict",
      },
    ],
  ];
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
