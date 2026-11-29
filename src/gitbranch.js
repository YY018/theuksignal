import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);

async function git(cwd, args, options = {}) {
  const { stdout } = await run("git", args, { cwd, maxBuffer: 256 * 1024 * 1024, windowsHide: true, ...options });
  return stdout;
}

async function writeTree(cwd, entries) {
  const input = entries.map(({ mode, type, sha, name }) => `${mode} ${type} ${sha}\t${name}`).join("\n") + "\n";
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["mktree"], { cwd, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
    child.stdin.end(input);
  });
}

/**
 * Replaces `branch` on the remote with ONE commit holding exactly `files` ({ path: "dir/name", source }),
 * without touching the working tree. Force-pushing a single commit keeps the repository small even though
 * a new image (or database) is stored on every run. Paths may be one folder deep.
 */
export async function replaceBranchFiles({ cwd, remote = "origin", branch, files, message }) {
  const root = new Map();
  const folders = new Map();
  for (const file of files) {
    const sha = (await git(cwd, ["hash-object", "-w", file.source])).trim();
    const [first, ...rest] = file.path.split("/");
    if (rest.length > 1) throw new Error(`Paths may be at most one folder deep: ${file.path}`);
    if (rest.length) {
      if (!folders.has(first)) folders.set(first, []);
      folders.get(first).push({ mode: "100644", type: "blob", sha, name: rest[0] });
    } else {
      root.set(first, { mode: "100644", type: "blob", sha, name: first });
    }
  }
  for (const [name, entries] of folders) {
    root.set(name, { mode: "040000", type: "tree", sha: await writeTree(cwd, entries), name });
  }
  const tree = await writeTree(cwd, [...root.values()]);
  const commit = (await git(cwd, ["commit-tree", tree, "-m", message])).trim();
  await git(cwd, ["push", "--force", remote, `${commit}:refs/heads/${branch}`]);
  return commit;
}

/** Copies `path` from the remote `branch` into `target`. Returns false if the branch or file does not exist yet. */
export async function restoreBranchFile({ cwd, remote = "origin", branch, path, target }) {
  try {
    await git(cwd, ["fetch", "--depth=1", remote, branch]);
  } catch {
    return false;
  }
  try {
    const content = await run("git", ["cat-file", "blob", `FETCH_HEAD:${path}`], {
      cwd, encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true,
    });
    await fs.writeFile(target, content.stdout);
    return true;
  } catch {
    return false;
  }
}
