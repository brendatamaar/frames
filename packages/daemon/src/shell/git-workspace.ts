import { execFile } from "node:child_process";
import { lstat, mkdir, symlink, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Context, Data, Effect, Layer, type Scope } from "effect";
import type { VariantId } from "../core/variant";

const execute = promisify(execFile);
export class WorkspaceError extends Data.TaggedError("WorkspaceError")<{
  readonly reason: string;
}> {}
export interface Workspace {
  readonly path: string;
  readonly base: string;
  readonly branch: string;
}
export class GitWorkspace extends Context.Service<
  GitWorkspace,
  {
    readonly create: (
      id: VariantId,
    ) => Effect.Effect<Workspace, WorkspaceError, Scope.Scope>;
    readonly pick: (
      workspace: Workspace,
    ) => Effect.Effect<void, WorkspaceError>;
  }
>()("frames/GitWorkspace") {}
const absent = (error: unknown) =>
  error !== null &&
  typeof error === "object" &&
  "code" in error &&
  error.code === "ENOENT";
export const gitWorkspaceDirectory = (project: string) => {
  const root = resolve(project);
  const git = async (args: string[], cwd = root) =>
    (
      await execute("git", args, {
        cwd,
        maxBuffer: 32 * 1024 * 1024,
        windowsHide: true,
      })
    ).stdout;
  const clean = async () => {
    if (resolve((await git(["rev-parse", "--show-toplevel"])).trim()) !== root)
      throw new Error("Start Frames at the git project root");
    if (
      (await git(["status", "--porcelain", "--untracked-files=normal"])).trim()
    )
      throw new Error(
        "Commit or stash project changes before creating or picking variants",
      );
  };
  return Layer.succeed(GitWorkspace, {
    create: (id) =>
      Effect.gen(function* () {
        const workspace = yield* Effect.acquireRelease(
          Effect.tryPromise({
            try: async () => {
              await clean();
              try {
                await git(["check-ignore", "--quiet", ".frames/probe"]);
              } catch {
                throw new Error(
                  "Add .frames/ to .gitignore before creating variants",
                );
              }
              const base = (await git(["rev-parse", "HEAD"])).trim();
              const directory = join(root, ".frames", "variants");
              for (const path of [join(root, ".frames"), directory]) {
                await mkdir(path, { recursive: true });
                const info = await lstat(path);
                if (!info.isDirectory() || info.isSymbolicLink())
                  throw new Error("Unsafe variant directory");
              }
              const path = join(directory, id),
                branch = `frames/${id}`;
              if ((await git(["branch", "--list", branch])).trim())
                throw new Error("Variant branch already exists");
              try {
                await lstat(path);
                throw new Error("Variant path already exists");
              } catch (error) {
                if (!absent(error)) throw error;
              }
              return { path, base, branch };
            },
            catch: (error) =>
              new WorkspaceError({
                reason:
                  error instanceof Error
                    ? error.message
                    : "Could not prepare variant workspace",
              }),
          }),
          (workspace) =>
            Effect.promise(async () => {
              const registered = (
                await git(["worktree", "list", "--porcelain"])
              )
                .split("\n")
                .includes(`worktree ${workspace.path}`);
              if (registered)
                await git(["worktree", "remove", "--force", workspace.path]);
              const branches = await git([
                "branch",
                "--list",
                workspace.branch,
              ]);
              if (branches.trim())
                await git(["branch", "-D", workspace.branch]);
            }),
        );
        yield* Effect.tryPromise({
          try: async () => {
            await git([
              "worktree",
              "add",
              "-b",
              workspace.branch,
              workspace.path,
              workspace.base,
            ]);
            const modules = join(root, "node_modules");
            try {
              await lstat(modules);
            } catch (error) {
              if (absent(error)) return;
              throw error;
            }
            await symlink(
              modules,
              join(workspace.path, "node_modules"),
              process.platform === "win32" ? "junction" : "dir",
            );
          },
          catch: () =>
            new WorkspaceError({
              reason:
                "Could not create variant worktree or share project dependencies",
            }),
        });
        return workspace;
      }),
    pick: (workspace) =>
      Effect.tryPromise({
        try: async () => {
          await clean();
          if ((await git(["rev-parse", "HEAD"])).trim() !== workspace.base)
            throw new Error(
              "Project HEAD changed; preserve this variant and reconcile it manually",
            );
          await git(["add", "--intent-to-add", "--", "."], workspace.path);
          const patch = await git(
            ["diff", "--binary", workspace.base, "--"],
            workspace.path,
          );
          if (!patch) return;
          const path = join(
            root,
            ".frames",
            `${workspace.branch.split("/")[1]}.patch`,
          );
          await writeFile(path, patch, { flag: "wx", mode: 0o600 });
          try {
            await git(["apply", "--check", "--binary", path]);
            await git(["apply", "--binary", path]);
          } finally {
            await unlink(path);
          }
        },
        catch: (error) =>
          new WorkspaceError({
            reason:
              error instanceof Error
                ? error.message
                : "Could not apply variant; worktree preserved",
          }),
      }),
  });
};
