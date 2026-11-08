import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  Annotation as AnnotationSchema,
  QueueOrder,
} from "@frames/protocol/schema";
import type { Annotation, CreateAnnotationInput } from "@frames/protocol/types";
import { Context, Data, Effect, Layer, Schema, Semaphore } from "effect";
import { step as agentStep } from "../core/agent";
import { annotationForDraft, step } from "../core/annotation-policy";
import {
  pending,
  type State as QueueState,
  step as queueStep,
} from "../core/queue";
import { step as statusStep } from "../core/status";
import { AgentStore } from "./agent-store";
import { annotationId } from "./annotation-boundary";
import { QueueStore } from "./queue-store";
import { StatusStore } from "./status-store";
export class StoreError extends Data.TaggedError("StoreError")<{
  readonly reason: string;
  readonly conflict?: boolean;
}> {}
export class AnnotationStore extends Context.Service<
  AnnotationStore,
  {
    readonly get: (
      id: string,
    ) => Effect.Effect<Annotation | undefined, StoreError>;
    readonly create: (
      draft: CreateAnnotationInput,
      png: Uint8Array,
    ) => Effect.Effect<Annotation, StoreError>;
  }
>()("frames/AnnotationStore") {}
const missing = (error: unknown) =>
  error !== null &&
  typeof error === "object" &&
  "code" in error &&
  error.code === "ENOENT";
export function annotationStoreDirectory(project: string) {
  const base = join(project, ".frames");
  const directory = join(base, "annotations");
  const shots = join(project, ".frames", "shots");
  const mutex = Semaphore.makeUnsafe(1);
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const regularDirectory = async (path: string, create = false) => {
    if (create) await mkdir(path, { recursive: true });
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Annotation directories cannot be symlinks");
  };
  const regularFile = async (path: string) => {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink())
      throw new Error("Annotation files cannot be symlinks");
  };
  const get = async (id: string) => {
    annotationId(id);
    try {
      await regularDirectory(base);
      await regularDirectory(directory);
      await regularFile(join(directory, `${id}.json`));
      const annotation = Schema.decodeUnknownSync(AnnotationSchema)(
        JSON.parse(await readFile(join(directory, `${id}.json`), "utf8")),
      );
      if (
        annotation.id !== id ||
        annotation.screenshot !== `.frames/shots/${id}.png`
      )
        throw new Error("Invalid annotation storage paths");
      try {
        await regularDirectory(shots);
        await regularFile(join(shots, `${id}.png`));
      } catch {
        throw new Error("Stored annotation screenshot is unavailable");
      }
      return annotation;
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  };
  const loadQueue = async (): Promise<QueueState> => {
    const annotations: QueueState["annotations"][number][] = [];
    try {
      await regularDirectory(base);
      await regularDirectory(directory);
      for (const file of await readdir(directory)) {
        if (!file.endsWith(".json")) continue;
        const id = annotationId(file.slice(0, -5));
        const annotation = await get(id);
        if (annotation) annotations.push({ ...annotation, id });
      }
    } catch (error) {
      if (!missing(error)) throw error;
    }
    let order: QueueState["order"] = [];
    const orderPath = join(base, "queue.json");
    try {
      await regularFile(orderPath);
      order = Schema.decodeUnknownSync(QueueOrder, {
        onExcessProperty: "error",
      })(JSON.parse(await readFile(orderPath, "utf8"))).ids;
      if (new Set(order).size !== order.length)
        throw new Error("Duplicate queue order IDs");
    } catch (error) {
      if (!missing(error)) throw error;
    }
    return { tag: "ready", annotations, order };
  };
  const atomicFile = async (path: string, bytes: string | Uint8Array) => {
    const temporary = `${path}.${randomUUID()}.tmp`;
    const failures: unknown[] = [];
    try {
      await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
      await rename(temporary, path);
    } catch (error) {
      failures.push(error);
    }
    try {
      await unlink(temporary);
    } catch (error) {
      if (!missing(error)) failures.push(error);
    }
    if (failures.length)
      throw new AggregateError(failures, "Atomic queue update failed");
  };
  const queue = Layer.succeed(QueueStore, {
    execute: (input) =>
      mutex
        .withPermit(
          Effect.tryPromise({
            try: async () => {
              const state = await loadQueue();
              const command = queueStep(state, input)[1][0];
              switch (command.tag) {
                case "Reject":
                  throw new StoreError({
                    reason: command.reason,
                    conflict: true,
                  });
                case "Snapshot":
                  return command.annotations;
                case "WriteAnnotation":
                  await atomicFile(
                    join(directory, `${command.annotation.id}.json`),
                    `${JSON.stringify(command.annotation, null, 2)}\n`,
                  );
                  break;
                case "WriteOrder":
                  await regularDirectory(base, true);
                  await atomicFile(
                    join(base, "queue.json"),
                    `${JSON.stringify({ version: 1, ids: command.ids }, null, 2)}\n`,
                  );
                  break;
                case "DeleteAnnotation": {
                  const id = command.annotation.id;
                  const image = await readFile(join(shots, `${id}.png`));
                  await unlink(join(shots, `${id}.png`));
                  try {
                    await unlink(join(directory, `${id}.json`));
                  } catch (error) {
                    try {
                      await atomicFile(join(shots, `${id}.png`), image);
                    } catch (restore) {
                      throw new AggregateError(
                        [error, restore],
                        "Delete rollback failed",
                      );
                    }
                    throw error;
                  }
                  break;
                }
              }
              notify();
              return pending(await loadQueue());
            },
            catch: (error) =>
              error instanceof StoreError
                ? error
                : new StoreError({
                    reason:
                      "Could not update the annotation queue; check project permissions",
                  }),
          }),
        )
        .pipe(Effect.uninterruptible),
    watch: (listener) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          listeners.add(listener);
        }),
        () =>
          Effect.sync(() => {
            listeners.delete(listener);
          }),
      ),
    shot: (id) =>
      mutex.withPermit(
        Effect.tryPromise({
          try: async () => {
            if (!(await get(id))) return undefined;
            return new Uint8Array(
              await readFile(join(shots, `${annotationId(id)}.png`)),
            );
          },
          catch: () => new StoreError({ reason: "Could not read screenshot" }),
        }),
      ),
  });
  const agents = Layer.succeed(AgentStore, {
    execute: (input) =>
      mutex
        .withPermit(
          Effect.tryPromise({
            try: async () => {
              const state =
                input.tag === "List"
                  ? await loadQueue()
                  : {
                      tag: "ready" as const,
                      annotations: await (async () => {
                        const item = await get(input.id);
                        return item ? [{ ...item, id: input.id }] : [];
                      })(),
                      order: [],
                    };
              const command = agentStep(state, input)[1][0];
              switch (command.tag) {
                case "Reject":
                  throw new StoreError({
                    reason: command.reason,
                    conflict: true,
                  });
                case "ReturnMany":
                  return {
                    tag: "many" as const,
                    annotations: command.annotations,
                  };
                case "ReturnAnnotation":
                  return {
                    tag: "annotation" as const,
                    annotation: command.annotation,
                  };
                case "ReturnContext":
                  return {
                    tag: "context" as const,
                    annotation: command.annotation,
                    png: new Uint8Array(
                      await readFile(
                        join(
                          shots,
                          `${annotationId(command.annotation.id)}.png`,
                        ),
                      ),
                    ),
                  };
                case "WriteAnnotation":
                  await atomicFile(
                    join(
                      directory,
                      `${annotationId(command.annotation.id)}.json`,
                    ),
                    `${JSON.stringify(command.annotation, null, 2)}\n`,
                  );
                  notify();
                  return {
                    tag: "annotation" as const,
                    annotation: command.annotation,
                  };
              }
            },
            catch: (error) =>
              error instanceof StoreError
                ? error
                : new StoreError({
                    reason:
                      "Could not access annotation context; check project permissions",
                  }),
          }),
        )
        .pipe(Effect.uninterruptible),
  });
  const annotations = Layer.succeed(AnnotationStore, {
    get: (id) =>
      mutex.withPermit(
        Effect.tryPromise({
          try: () => get(id),
          catch: () => new StoreError({ reason: "Could not read annotation" }),
        }),
      ),
    create: (draft, png) =>
      mutex
        .withPermit(
          Effect.tryPromise({
            try: async () => {
              const annotation = annotationForDraft(draft);
              const existing = await get(draft.id);
              const sameImage = existing
                ? Buffer.from(
                    await readFile(join(shots, `${draft.id}.png`)),
                  ).equals(Buffer.from(png))
                : true;
              const command = step(
                { tag: "ready" },
                { tag: "Propose", annotation, existing, sameImage },
              )[1][0];
              if (command.tag === "Conflict")
                throw new StoreError({
                  reason: "Annotation ID already has different content",
                  conflict: true,
                });
              if (command.tag === "ReturnExisting")
                return existing ?? annotation;
              await regularDirectory(base, true);
              await regularDirectory(directory, true);
              await regularDirectory(shots, true);
              const suffix = randomUUID();
              const jsonTemp = join(directory, `${draft.id}.${suffix}.tmp`);
              const shotTemp = join(shots, `${draft.id}.${suffix}.tmp`);
              const failures: unknown[] = [];
              try {
                await writeFile(shotTemp, png, { flag: "wx", mode: 0o600 });
                await writeFile(
                  jsonTemp,
                  `${JSON.stringify(annotation, null, 2)}\n`,
                  { flag: "wx", mode: 0o600 },
                );
                await rename(shotTemp, join(shots, `${draft.id}.png`));
                await rename(jsonTemp, join(directory, `${draft.id}.json`));
              } catch (error) {
                failures.push(error);
              }
              for (const file of [
                jsonTemp,
                shotTemp,
                ...(failures.length ? [join(shots, `${draft.id}.png`)] : []),
              ])
                try {
                  await unlink(file);
                } catch (error) {
                  if (!missing(error)) failures.push(error);
                }
              if (failures.length)
                throw new AggregateError(
                  failures,
                  "Atomic annotation write failed",
                );
              notify();
              return annotation;
            },
            catch: (error) =>
              error instanceof StoreError
                ? error
                : new StoreError({
                    reason: "Could not persist annotation and screenshot",
                  }),
          }),
        )
        .pipe(Effect.uninterruptible),
  });
  const statuses = Layer.succeed(StatusStore, {
    history: mutex.withPermit(
      Effect.tryPromise({
        try: async () =>
          (await loadQueue()).annotations.filter(
            (item) => item.status !== "pending",
          ),
        catch: () =>
          new StoreError({ reason: "Could not read annotation history" }),
      }),
    ),
    change: (input) =>
      mutex
        .withPermit(
          Effect.tryPromise({
            try: async () => {
              const commands = statusStep(await loadQueue(), input)[1];
              for (const command of commands) {
                if (command.tag === "Reject")
                  throw new StoreError({
                    reason: command.reason,
                    conflict: true,
                  });
                for (const annotation of command.annotations) {
                  await atomicFile(
                    join(directory, `${annotationId(annotation.id)}.json`),
                    `${JSON.stringify(annotation, null, 2)}\n`,
                  );
                  notify();
                }
              }
            },
            catch: (error) =>
              error instanceof StoreError
                ? error
                : new StoreError({
                    reason:
                      "Could not update annotation status; refresh before retrying",
                  }),
          }),
        )
        .pipe(Effect.uninterruptible),
  });
  return Layer.mergeAll(annotations, queue, agents, statuses);
}
