import type { Annotation } from "@frames/protocol/types";
import { Context, type Effect } from "effect";
import type { Input } from "../core/agent";
import type { StoreError } from "./annotation-store";
export type AgentResult =
  | { readonly tag: "many"; readonly annotations: readonly Annotation[] }
  | {
      readonly tag: "context";
      readonly annotation: Annotation;
      readonly png: Uint8Array<ArrayBuffer>;
    }
  | { readonly tag: "annotation"; readonly annotation: Annotation };
export class AgentStore extends Context.Service<
  AgentStore,
  { readonly execute: (input: Input) => Effect.Effect<AgentResult, StoreError> }
>()("frames/AgentStore") {}
