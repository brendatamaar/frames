import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { Annotation as AnnotationSchema } from "@frames/protocol/schema";
import type { Annotation, CreateAnnotationInput } from "@frames/protocol/types";
import { Context, Data, Effect, Layer, Schema, Semaphore } from "effect";
import { annotationForDraft, step } from "../core/annotation-policy";
import { annotationId } from "./annotation-boundary";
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
  return Layer.succeed(AnnotationStore, {
    get: (id) =>
      Effect.tryPromise({
        try: () => get(id),
        catch: () => new StoreError({ reason: "Could not read annotation" }),
      }),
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
}
