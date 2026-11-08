import { Context, type Effect } from "effect";
import type { Item } from "../core/queue";
import type { Input } from "../core/status";
import type { StoreError } from "./annotation-store";
export class StatusStore extends Context.Service<
  StatusStore,
  {
    readonly history: Effect.Effect<readonly Item[], StoreError>;
    readonly change: (input: Input) => Effect.Effect<void, StoreError>;
  }
>()("frames/StatusStore") {}
