import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

type WriteResult = { committed: boolean; conflict?: string };

type GitResult = { ok: boolean; stdout: string };

function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((done) => {
    execFile("git", ["-C", cwd, ...args], (error, stdout) => {
      done({ ok: error === null, stdout });
    });
  });
}

async function writeOnce(memoryDir: string, file: string): Promise<WriteResult> {
  const root = await git(memoryDir, ["rev-parse", "--show-toplevel"]);
  if (!root.ok) return { committed: false };
  const repo = root.stdout.trim();
  if (realpathSync(repo) !== realpathSync(memoryDir)) return { committed: false };
  const target = resolve(memoryDir, file);

  await git(repo, ["add", "--", target]);
  const staged = await git(repo, ["diff", "--cached", "--name-only", "--", target]);
  const rel = staged.stdout.trim();
  if (rel === "") return { committed: false };
  const commit = await git(repo, ["commit", "-m", `memory: ${rel}`, "--", target]);
  if (!commit.ok) return { committed: false };

  const upstream = await git(repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (!upstream.ok) return { committed: true };

  const pull = await git(repo, ["pull", "--rebase"]);
  if (!pull.ok) {
    const unmerged = await git(repo, ["diff", "--name-only", "--diff-filter=U"]);
    await git(repo, ["rebase", "--abort"]);
    const files = unmerged.stdout.split("\n").map((f) => f.trim()).filter((f) => f !== "");
    if (files.length > 0) {
      return { committed: true, conflict: `Conflict in ${files.join(", ")}: read both versions and write one.` };
    }
    return { committed: true };
  }

  await git(repo, ["push"]);
  return { committed: true };
}

export function createMemoryWriter(memoryDir: string): { wrote(file: string): Promise<WriteResult> } {
  let queue: Promise<unknown> = Promise.resolve();
  return {
    wrote(file: string) {
      const result = queue.then(() => writeOnce(memoryDir, file));
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}
