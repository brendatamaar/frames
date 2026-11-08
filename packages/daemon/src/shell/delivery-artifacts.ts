import { randomUUID } from "node:crypto";
import { lstat, mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Context, Data, Effect, Layer } from "effect";
import type { Context as DeliveryContext, ImagePath } from "../core/delivery";
import type { AgentContext } from "./agent-gateway";
import { annotationId } from "./annotation-boundary";
export class ArtifactError extends Data.TaggedError("ArtifactError")<{
  readonly reason: string;
}> {}
export class DeliveryArtifacts extends Context.Service<
  DeliveryArtifacts,
  {
    readonly save: (
      context: AgentContext,
    ) => Effect.Effect<DeliveryContext, ArtifactError>;
  }
>()("frames/DeliveryArtifacts") {}
export const deliveryArtifactDirectory = (project: string) =>
  Layer.succeed(DeliveryArtifacts, {
    save: (context) =>
      Effect.tryPromise({
        try: async () => {
          const base = resolve(project, ".frames"),
            directory = join(base, "delivery");
          for (const path of [base, directory]) {
            await mkdir(path, { recursive: true });
            const info = await lstat(path);
            if (!info.isDirectory() || info.isSymbolicLink())
              throw new Error("Unsafe delivery directory");
          }
          const path = join(
            directory,
            `${annotationId(context.annotation.id)}.png`,
          );
          const temporary = `${path}.${randomUUID()}.tmp`;
          const failures: unknown[] = [];
          try {
            await writeFile(temporary, context.png, {
              mode: 0o600,
              flag: "wx",
            });
            await rename(temporary, path);
          } catch (error) {
            failures.push(error);
          }
          try {
            await unlink(temporary);
          } catch (error) {
            if (
              !(
                error &&
                typeof error === "object" &&
                "code" in error &&
                error.code === "ENOENT"
              )
            )
              failures.push(error);
          }
          if (failures.length)
            throw new AggregateError(
              failures,
              "Delivery artifact write failed",
            );
          return {
            annotation: context.annotation,
            imagePath: path as ImagePath,
          };
        },
        catch: () =>
          new ArtifactError({
            reason:
              "Could not prepare delivery images; check project permissions",
          }),
      }).pipe(Effect.uninterruptible),
  });
