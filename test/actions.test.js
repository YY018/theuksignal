import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { replaceBranchFiles, restoreBranchFile } from "../src/gitbranch.js";
import { publicImageUrl } from "../src/instagram.js";
import { findDueSlot } from "../src/scheduler.js";

test("a slot is due from its time until the grace window ends (GitHub runs start late)", () => {
  // November: UK time = UTC.
  assert.equal(findDueSlot(new Date("2026-11-29T08:07:00Z")).track, "uk_politics");
  assert.equal(findDueSlot(new Date("2026-11-29T09:29:00Z")).track, "uk_politics"); // 89 minutes late
  assert.equal(findDueSlot(new Date("2026-11-29T09:31:00Z")), null);
  assert.equal(findDueSlot(new Date("2026-11-29T07:55:00Z")), null);
  assert.equal(findDueSlot(new Date("2026-11-29T10:37:00Z")).track, "football"); // the newest due slot wins
  assert.equal(findDueSlot(new Date("2026-11-29T10:37:00Z")).key, "2026-11-29-10");
  // July (BST): 17:00 in London is 16:00 UTC.
  assert.equal(findDueSlot(new Date("2026-07-01T16:07:00Z")).track, "celtic");
  assert.equal(findDueSlot(new Date("2026-07-01T16:07:00Z")).minutesLate, 7);
});

test("public image URLs keep the base path (GitHub raw) and work for plain origins (ngrok)", () => {
  assert.equal(
    publicImageUrl("/assets/a-1.jpg", "https://raw.githubusercontent.com/me/theuksignal/media/"),
    "https://raw.githubusercontent.com/me/theuksignal/media/assets/a-1.jpg",
  );
  assert.equal(
    publicImageUrl("/assets/a-1.jpg", "https://raw.githubusercontent.com/me/theuksignal/media"),
    "https://raw.githubusercontent.com/me/theuksignal/media/assets/a-1.jpg",
  );
  assert.equal(publicImageUrl("/assets/a-1.jpg", "https://x.ngrok-free.dev"), "https://x.ngrok-free.dev/assets/a-1.jpg");
});

test("branch files are replaced by a single commit and can be restored", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "branch-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  const remote = path.join(directory, "remote.git");
  const repo = path.join(directory, "repo");
  git(directory, "init", "--bare", "-b", "main", remote);
  git(directory, "init", "-b", "main", repo);
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "remote", "add", "origin", remote);

  const first = path.join(directory, "one.jpg");
  const second = path.join(directory, "two.jpg");
  await fs.writeFile(first, Buffer.from([1, 2, 3]));
  await fs.writeFile(second, Buffer.from([4, 5, 6, 7]));

  assert.equal(await restoreBranchFile({ cwd: repo, branch: "media", path: "assets/one.jpg", target: path.join(directory, "x") }), false);
  await replaceBranchFiles({ cwd: repo, branch: "media", files: [{ path: "assets/one.jpg", source: first }], message: "one" });
  await replaceBranchFiles({ cwd: repo, branch: "media", files: [{ path: "assets/two.jpg", source: second }], message: "two" });

  assert.equal(git(remote, "rev-list", "--count", "media").trim(), "1"); // history does not grow
  assert.deepEqual(git(remote, "ls-tree", "-r", "--name-only", "media").trim().split("\n"), ["assets/two.jpg"]);

  const restored = path.join(directory, "restored.jpg");
  assert.equal(await restoreBranchFile({ cwd: repo, branch: "media", path: "assets/two.jpg", target: restored }), true);
  assert.deepEqual([...await fs.readFile(restored)], [4, 5, 6, 7]);
});
