export type BindHost = string & { readonly __bindHost: unique symbol };
export type Port = number & { readonly __port: unique symbol };
export type Token = string & { readonly __token: unique symbol };
export type Access =
  | { readonly tag: "local" }
  | { readonly tag: "token"; readonly secret: Token };
export interface ConnectionConfig {
  readonly host: BindHost;
  readonly port: Port;
  readonly access: Access;
}
export type State = { readonly tag: "ready" };
export type Input = {
  readonly tag: "Request";
  readonly access: Access["tag"];
  readonly credentialMatches: boolean;
  readonly originAllowed: boolean;
  readonly hostAllowed: boolean;
};
export type Command =
  | { readonly tag: "Forward" }
  | { readonly tag: "RejectUnauthorized" };
export function step(
  state: State,
  input: Input,
): readonly [State, readonly Command[]] {
  return [
    state,
    [
      {
        tag:
          input.hostAllowed &&
          (input.access === "local" ||
            (input.credentialMatches && input.originAllowed))
            ? "Forward"
            : "RejectUnauthorized",
      },
    ],
  ];
}
export function run(state: State, inputs: readonly Input[]) {
  return inputs.reduce<readonly [State, readonly Command[]]>(
    ([previous, commands], input) => {
      const [next, emitted] = step(previous, input);
      return [next, [...commands, ...emitted]];
    },
    [state, []],
  );
}
