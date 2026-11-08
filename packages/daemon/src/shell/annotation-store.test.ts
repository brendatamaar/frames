import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Annotation } from "@frames/protocol/types";
import { Effect, Layer } from "effect";
import { annotationForDraft, step } from "../core/annotation-policy";
import { parseCreate, parsePng } from "./annotation-boundary";
import { pngData, sampleDraft } from "./annotation-fixture";
import {
  AnnotationStore,
  annotationStoreDirectory,
  StoreError,
} from "./annotation-store";

for (const adapter of ["filesystem", "Layer memory"] as const)
  test(`annotation store contract ${adapter}: missing, create, duplicate, conflict, concurrency and atomic JSON`, async () => {
    await mkdir(".frames/dist", { recursive: true });
    const directory = await mkdtemp(resolve(".frames/dist/annotation-store-"));
    const memory = new Map<string, { annotation: Annotation; image: string }>();
    const layer =
      adapter === "filesystem"
        ? annotationStoreDirectory(directory)
        : Layer.succeed(AnnotationStore, {
            get: (id) => Effect.sync(() => memory.get(id)?.annotation),
            create: (draft, bytes) =>
              Effect.gen(function* () {
                const annotation = annotationForDraft(draft),
                  existing = memory.get(draft.id);
                const image = Buffer.from(bytes).toString("base64");
                const action = step(
                  { tag: "ready" },
                  {
                    tag: "Propose",
                    annotation,
                    existing: existing?.annotation,
                    sameImage: existing?.image === image,
                  },
                )[1][0];
                if (action.tag === "Conflict")
                  return yield* Effect.fail(
                    new StoreError({ reason: "Conflict", conflict: true }),
                  );
                if (action.tag === "Write")
                  memory.set(draft.id, { annotation, image });
                return existing?.annotation ?? annotation;
              }),
          });
    const draft = sampleDraft(),
      png = parsePng(pngData);
    const use = <A, E>(f: Effect.Effect<A, E, AnnotationStore>) =>
      Effect.runPromise(f.pipe(Effect.provide(layer)));
    expect(
      await use(
        Effect.gen(function* () {
          const store = yield* AnnotationStore;
          return yield* store.get(draft.id);
        }),
      ),
    ).toBeUndefined();
    const create = (input = draft) =>
      use(
        Effect.gen(function* () {
          const store = yield* AnnotationStore;
          return yield* store.create(input, png);
        }),
      );
    const values = await Promise.all([create(), create(), create()]);
    for (const value of values)
      expect(value).toEqual(annotationForDraft(draft));
    await expect(create({ ...draft, comment: "Different" })).rejects.toThrow();
    expect(await create()).toEqual(annotationForDraft(draft));
    if (adapter === "filesystem") {
      const files = await readdir(`${directory}/.frames/annotations`);
      expect(files).toEqual([`${draft.id}.json`]);
      expect(
        JSON.parse(
          await readFile(
            `${directory}/.frames/annotations/${draft.id}.json`,
            "utf8",
          ),
        ),
      ).toEqual(annotationForDraft(draft));
      expect(
        new Uint8Array(
          await readFile(`${directory}/.frames/shots/${draft.id}.png`),
        ),
      ).toEqual(png);
      expect(
        (await readdir(`${directory}/.frames/shots`)).some((file) =>
          file.endsWith(".tmp"),
        ),
      ).toBe(false);
    }
  });
test("filesystem faults and corrupt existing JSON remain explicit and do not overwrite", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/store-fault-"));
  await mkdir(`${project}/.frames/annotations`, { recursive: true });
  const draft = sampleDraft();
  await writeFile(`${project}/.frames/annotations/${draft.id}.json`, "corrupt");
  const layer = annotationStoreDirectory(project);
  const outcome = await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AnnotationStore;
      return yield* store.create(draft, parsePng(pngData));
    }).pipe(Effect.provide(layer), Effect.result),
  );
  expect(outcome._tag).toBe("Failure");
  expect(
    await readFile(`${project}/.frames/annotations/${draft.id}.json`, "utf8"),
  ).toBe("corrupt");
});
test("production boundaries reject invalid context, traversal, geometry and PNG input", () => {
  const sample = sampleDraft();
  for (const change of [
    { id: "../escape" },
    { comment: " " },
    { route: "//evil.test" },
    { route: "/../__frames/auth" },
    { viewport: { width: 0, height: 900 } },
    { target: { ...sample.target, html: "x".repeat(4097) } },
    { target: { ...sample.target, box: { x: NaN, y: 0, w: 1, h: 1 } } },
    {
      target: {
        ...sample.target,
        source: { file: "../bad.tsx", line: 1, column: 1 },
      },
    },
  ])
    expect(() => parseCreate({ ...sample, ...change })).toThrow();
  for (const data of [
    "",
    "data:image/jpeg;base64,YQ==",
    "data:image/png;base64,YQ==",
    pngData.replace("iVBOR", "!VBOR"),
  ])
    expect(() => parsePng(data)).toThrow();
  expect(parseCreate(JSON.parse(JSON.stringify(sample)))).toEqual(sample);
});

test("store refuses symlinked directories and missing screenshots", async () => {
  const { symlink, unlink } = await import("node:fs/promises");
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/store-symlink-"));
  const outside = await mkdtemp(resolve(".frames/dist/store-outside-"));
  await symlink(outside, `${project}/.frames`, "junction");
  const draft = sampleDraft();
  const refused = await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AnnotationStore;
      return yield* store.create(draft, parsePng(pngData));
    }).pipe(Effect.provide(annotationStoreDirectory(project)), Effect.result),
  );
  expect(refused._tag).toBe("Failure");
  expect(await readdir(outside)).toEqual([]);
  const normal = await mkdtemp(resolve(".frames/dist/store-missing-shot-"));
  const layer = annotationStoreDirectory(normal);
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AnnotationStore;
      yield* store.create(draft, parsePng(pngData));
    }).pipe(Effect.provide(layer)),
  );
  await unlink(`${normal}/.frames/shots/${draft.id}.png`);
  const missingShot = await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AnnotationStore;
      return yield* store.get(draft.id);
    }).pipe(Effect.provide(layer), Effect.result),
  );
  expect(missingShot._tag).toBe("Failure");
});

test("stamped source location survives persistence alongside unchanged DOM context", async () => {
  await mkdir(".frames/dist", { recursive: true });
  const project = await mkdtemp(resolve(".frames/dist/store-source-"));
  const sample = sampleDraft();
  const draft = parseCreate({
    ...sample,
    target: {
      ...sample.target,
      source: { file: "src/Card.svelte", line: 7, column: 3 },
    },
  });
  const saved = await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AnnotationStore;
      yield* store.create(draft, parsePng(pngData));
      return yield* store.get(draft.id);
    }).pipe(Effect.provide(annotationStoreDirectory(project))),
  );
  expect(saved?.target).toEqual(draft.target);
});
