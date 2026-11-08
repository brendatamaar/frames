import type { PendingAnnotation } from "@frames/protocol/types";
import { Context, type Effect, type Scope } from "effect";
import type { Input } from "../core/queue";
import type { StoreError } from "./annotation-store";
export class QueueStore extends Context.Service<
  QueueStore,
  {
    readonly execute: (
      input: Input,
    ) => Effect.Effect<readonly PendingAnnotation[], StoreError>;
    readonly watch: (
      notify: () => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly shot: (
      id: string,
    ) => Effect.Effect<Uint8Array<ArrayBuffer> | undefined, StoreError>;
  }
>()("frames/QueueStore") {}
