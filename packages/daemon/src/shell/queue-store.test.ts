import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AnnotationComment } from "@frames/protocol/schema";
import { Effect, Layer, Schema } from "effect";
import { annotationForDraft } from "../core/annotation-policy";
import { pending, type State, step } from "../core/queue";
import { parseCreate, parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import {
  AnnotationStore,
  annotationStoreDirectory,
  StoreError,
} from "./annotation-store";
import { QueueStore } from "./queue-store";

const one = sampleDraft(),
  two = parseCreate({ ...one, id: `ann_${"b".repeat(32)}` });
for (const adapter of ["filesystem", "Layer memory"] as const)
  test(`QueueStore contract ${adapter}: edits, order, deletion, notifications and nonpending protection`, async () => {
    await mkdir(".frames/dist", { recursive: true });
    const project = await mkdtemp(resolve(".frames/dist/queue-contract-"));
    const records = [one, two].map((draft) => ({
      ...annotationForDraft(draft),
      id: draft.id,
    }));
    let memory: State = { tag: "ready", annotations: records, order: [] };
    const listeners = new Set<() => void>();
    const memoryLayer = Layer.succeed(QueueStore, {
      execute: (input) =>
        Effect.gen(function* () {
          const command = step(memory, input)[1][0];
          switch (command.tag) {
            case "Reject":
              return yield* Effect.fail(
                new StoreError({ reason: command.reason, conflict: true }),
              );
            case "Snapshot":
              return command.annotations;
            case "WriteAnnotation":
              memory = {
                ...memory,
                annotations: memory.annotations.map((item) =>
                  item.id === command.annotation.id ? command.annotation : item,
                ),
              };
              break;
            case "WriteOrder":
              memory = { ...memory, order: command.ids };
              break;
            case "DeleteAnnotation":
              memory = {
                ...memory,
                annotations: memory.annotations.filter(
                  (item) => item.id !== command.annotation.id,
                ),
              };
              break;
          }
          for (const listener of listeners) listener();
          return pending(memory);
        }),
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
        Effect.sync(() =>
          memory.annotations.some((item) => item.id === id)
            ? parsePng(pngData)
            : undefined,
        ),
    });
    let layer =
      adapter === "filesystem"
        ? annotationStoreDirectory(project)
        : memoryLayer;
    if (adapter === "filesystem")
      await Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* AnnotationStore;
          for (const draft of [one, two])
            yield* store.create(draft, parsePng(pngData));
        }).pipe(Effect.provide(annotationStoreDirectory(project))),
      );
    const execute = (input: Parameters<typeof step>[1]) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const store = yield* QueueStore;
          return yield* store.execute(input);
        }).pipe(Effect.provide(layer)),
      );
    expect((await execute({ tag: "Refresh" })).map((item) => item.id)).toEqual([
      one.id,
      two.id,
    ]);
    let notifications = 0;
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const queue = yield* QueueStore;
          yield* queue.watch(() => {
            notifications++;
          });
          const edited = yield* queue.execute({
            tag: "ChangeComment",
            id: one.id,
            comment: Schema.decodeUnknownSync(AnnotationComment)("Updated"),
          });
          expect(edited[0].comment).toBe("Updated");
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(notifications).toBe(1);
    expect(
      (await execute({ tag: "Order", ids: [two.id, one.id] })).map(
        (item) => item.id,
      ),
    ).toEqual([two.id, one.id]);
    expect(notifications).toBe(1);
    if (adapter === "filesystem") layer = annotationStoreDirectory(project);
    expect((await execute({ tag: "Refresh" })).map((item) => item.id)).toEqual([
      two.id,
      one.id,
    ]);
    await expect(
      execute({ tag: "Order", ids: [one.id, one.id] }),
    ).rejects.toThrow();
    expect(
      (await execute({ tag: "Discard", id: one.id })).map((item) => item.id),
    ).toEqual([two.id]);
    expect(
      (await execute({ tag: "Discard", id: one.id })).map((item) => item.id),
    ).toEqual([two.id]);
    if (adapter === "filesystem") {
      await expect(
        readFile(`${project}/.frames/annotations/${one.id}.json`),
      ).rejects.toThrow();
      await expect(
        readFile(`${project}/.frames/shots/${one.id}.png`),
      ).rejects.toThrow();
      const path = `${project}/.frames/annotations/${two.id}.json`;
      const record = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ ...record, status: "sent" }));
    } else
      memory = {
        ...memory,
        annotations: memory.annotations.map((item) => ({
          ...item,
          status: "sent",
        })),
      };
    expect(await execute({ tag: "Refresh" })).toEqual([]);
    await expect(execute({ tag: "Discard", id: two.id })).rejects.toThrow();
  });

test("store create notifies scoped queue watchers and corrupt order remains explicit", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/queue-events-"));
  const layer = annotationStoreDirectory(project);
  let changed = 0;
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const queue = yield* QueueStore,
          store = yield* AnnotationStore;
        expect(yield* queue.execute({ tag: "Refresh" })).toEqual([]);
        yield* queue.watch(() => {
          changed++;
        });
        yield* store.create(one, parsePng(pngData));
      }),
    ).pipe(Effect.provide(layer)),
  );
  expect(changed).toBe(1);
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AnnotationStore;
      yield* store.create(two, parsePng(pngData));
    }).pipe(Effect.provide(layer)),
  );
  expect(changed).toBe(1);
  await writeFile(`${project}/.frames/queue.json`, "corrupt");
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const queue = yield* QueueStore;
      return yield* queue.execute({ tag: "Refresh" });
    }).pipe(Effect.provide(layer), Effect.result),
  );
  expect(outcome._tag).toBe("Failure");
});
