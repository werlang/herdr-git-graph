import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  discardAllPlan,
  checkoutFailureMessage,
  discardDialogMatches,
  discardFileArgs,
  linkedWorktreePrefixes,
  parseGitlinks,
  parseStatusEntries,
  parseWorktreeList,
  stageAllPlan,
  unstageAllArgs,
  unstageArgs,
  workingTreeState,
  worktreeDiffArgs,
} from "../mods/git-graph/git-logic.js";

const env = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "Git Graph Test",
  GIT_AUTHOR_EMAIL: "git-graph@example.test",
  GIT_COMMITTER_NAME: "Git Graph Test",
  GIT_COMMITTER_EMAIL: "git-graph@example.test",
};

/** Creates a disposable repository with a local identity. */
function makeRepo(t, prefix = "gg-test-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Git Graph Test");
  git(dir, "config", "user.email", "git-graph@example.test");
  return dir;
}

/** Runs git and returns stdout, letting a non-zero exit fail the test. */
function git(dir, ...args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
}

/** Runs git that is expected to fail (a merge conflict, for example). */
function gitMaybeFail(dir, ...args) {
  try {
    return { code: 0, stdout: git(dir, ...args), stderr: "" };
  } catch (error) {
    return {
      code: typeof error.status === "number" ? error.status : 1,
      stdout: String(error.stdout ?? ""),
      stderr: String(error.stderr ?? ""),
    };
  }
}

test("checkout failure reports Git's reason without discarding WIP", (t) => {
  const dir = makeRepo(t);
  write(dir, "file.txt", "original\n");
  commitAll(dir, "initial");
  git(dir, "checkout", "-qb", "other");
  write(dir, "file.txt", "other branch\n");
  commitAll(dir, "other");
  git(dir, "checkout", "-q", "main");
  write(dir, "file.txt", "uncommitted\n");

  const result = gitMaybeFail(dir, "checkout", "--end-of-options", "other");
  assert.notEqual(result.code, 0);
  assert.match(checkoutFailureMessage(result), /local changes.*would be overwritten/is);
  assert.equal(read(dir, "file.txt"), "uncommitted\n");
  assert.equal(git(dir, "branch", "--show-current").trim(), "main");
  assert.equal(checkoutFailureMessage({ stdout: " fallback " }), "fallback");
  assert.equal(checkoutFailureMessage(new Error("execution failed")), "execution failed");
  assert.equal(checkoutFailureMessage("execution failed"), "execution failed");
  assert.equal(checkoutFailureMessage({}), "Checkout failed");
});

function write(dir, path, text) {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
}

function read(dir, path) {
  return readFileSync(join(dir, path), "utf8");
}

function commitAll(dir, message) {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
}

function statusSnapshot(dir) {
  return git(dir, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching");
}

function headExists(dir) {
  return gitMaybeFail(dir, "rev-parse", "--verify", "HEAD").code === 0;
}

/** Mirrors what the mod loads before planning a batch discard. */
function discardContext(dir) {
  const entries = parseStatusEntries(
    git(dir, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching")
  );
  const prefixes = linkedWorktreePrefixes(dir, parseWorktreeList(git(dir, "worktree", "list", "--porcelain")));
  const gitlinks = parseGitlinks(git(dir, "ls-files", "--stage", "-z"));
  const hasHead = headExists(dir);
  const headPaths = new Set();
  if (hasHead) {
    const changed = [...new Set(entries.filter((entry) => !entry.state.ignored).map((entry) => entry.path))].filter(
      (path) => path && !path.endsWith("/")
    );
    if (changed.length > 0) {
      const out = git(dir, "ls-tree", "-r", "-z", "--name-only", "HEAD", "--", ...changed);
      for (const path of out.split("\0")) if (path) headPaths.add(path);
    }
  }
  return { entries, prefixes, gitlinks, hasHead, headPaths };
}

/** Mirrors the fresh status Stage All loads instead of its cached display. */
function stageContext(dir) {
  const entries = parseStatusEntries(
    git(dir, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all")
  );
  const prefixes = linkedWorktreePrefixes(dir, parseWorktreeList(git(dir, "worktree", "list", "--porcelain")));
  const gitlinks = parseGitlinks(git(dir, "ls-files", "--stage", "-z"));
  return { entries, prefixes, gitlinks };
}

function runSteps(dir, steps) {
  for (const args of steps) git(dir, ...args);
}

test("Discard All: untracked collision blocks with toggle off, then deletes explicitly with toggle on", (t) => {
  const dir = makeRepo(t);
  write(dir, "tracked.txt", "HEAD bytes\n");
  commitAll(dir, "base");
  git(dir, "rm", "--cached", "--quiet", "tracked.txt");
  write(dir, "tracked.txt", "untracked recreated bytes\n");
  const before = statusSnapshot(dir);

  const context = discardContext(dir);
  const off = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: false,
  });
  assert.match(off.blocked, /Untracked files occupy paths/);
  assert.deepEqual(off.steps, []);
  assert.equal(read(dir, "tracked.txt"), "untracked recreated bytes\n");
  assert.equal(statusSnapshot(dir), before);

  const on = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: true,
  });
  assert.equal(on.blocked, null);
  assert.deepEqual(on.delete, ["tracked.txt"]);
  assert.equal(on.steps.length, 2);
  // The clean is an explicit path, never the repository-wide `clean -fd .`.
  assert.deepEqual(on.steps[0], ["--literal-pathspecs", "clean", "-f", "-d", "--", "tracked.txt"]);

  runSteps(dir, on.steps);
  assert.equal(read(dir, "tracked.txt"), "HEAD bytes\n");
  assert.equal(git(dir, "status", "--porcelain=v1").trim(), "");
});

test("Discard All: a tracked file replaced by an untracked directory keeps its bytes without the toggle", (t) => {
  const dir = makeRepo(t);
  write(dir, "gone.txt", "HEAD file\n");
  commitAll(dir, "base");
  git(dir, "rm", "--cached", "--quiet", "gone.txt");
  rmSync(join(dir, "gone.txt"));
  write(dir, "gone.txt/child.txt", "untracked child\n");
  const before = statusSnapshot(dir);

  const context = discardContext(dir);
  const off = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: false,
  });
  assert.match(off.blocked, /Untracked files occupy paths/);
  assert.deepEqual(off.steps, []);
  assert.equal(read(dir, "gone.txt/child.txt"), "untracked child\n");
  assert.equal(statusSnapshot(dir), before);

  const on = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: true,
  });
  runSteps(dir, on.steps);
  assert.equal(read(dir, "gone.txt"), "HEAD file\n");
  assert.equal(existsSync(join(dir, "gone.txt/child.txt")), false);
});

test("Discard All: ignored files survive the toggle and an ignored collision always blocks", (t) => {
  const dir = makeRepo(t);
  write(dir, ".gitignore", "ignored.txt\n");
  write(dir, "tracked.txt", "HEAD\n");
  commitAll(dir, "base");
  write(dir, "tracked.txt", "modified\n");
  write(dir, "ignored.txt", "ignored bytes\n");

  const context = discardContext(dir);
  const plan = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: true,
  });
  assert.equal(plan.blocked, null);
  assert.deepEqual(plan.delete, []);
  assert.deepEqual(plan.ignored, ["ignored.txt"]);
  runSteps(dir, plan.steps);
  assert.equal(read(dir, "ignored.txt"), "ignored bytes\n");
  assert.equal(read(dir, "tracked.txt"), "HEAD\n");

  // A tracked deletion whose path now contains an ignored file cannot be
  // restored without destroying ignored bytes: the whole plan blocks.
  const blockedDir = makeRepo(t, "gg-ignored-");
  write(blockedDir, ".gitignore", "gone.txt/keep.log\n");
  write(blockedDir, "gone.txt", "HEAD file\n");
  commitAll(blockedDir, "base");
  git(blockedDir, "rm", "--cached", "--quiet", "gone.txt");
  rmSync(join(blockedDir, "gone.txt"));
  write(blockedDir, "gone.txt/keep.log", "ignored child\n");
  const blockedContext = discardContext(blockedDir);
  const blocked = discardAllPlan(blockedContext.entries, {
    hasHead: blockedContext.hasHead,
    headPaths: blockedContext.headPaths,
    deleteUntracked: true,
  });
  assert.match(blocked.blocked, /ignored file/i);
  assert.deepEqual(blocked.steps, []);
  assert.equal(read(blockedDir, "gone.txt/keep.log"), "ignored child\n");
});

test("Discard All: intent-to-add bytes are kept, not restored or deleted", (t) => {
  const dir = makeRepo(t);
  write(dir, "tracked.txt", "HEAD\n");
  commitAll(dir, "base");
  write(dir, "tracked.txt", "modified\n");
  write(dir, "intent.txt", "intent bytes\n");
  git(dir, "add", "-N", "intent.txt");

  const context = discardContext(dir);
  const plan = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: true,
  });
  assert.equal(plan.blocked, null);
  assert.equal(plan.delete.includes("intent.txt"), false);
  assert.equal(plan.restore.includes("intent.txt"), false);
  assert.deepEqual(plan.intent, ["intent.txt"]);
  assert.deepEqual(plan.keep, []);
  assert.deepEqual(plan.steps, [
    ["--literal-pathspecs", "rm", "--cached", "--quiet", "-f", "--", "intent.txt"],
    ["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", "tracked.txt"],
  ]);
  runSteps(dir, plan.steps);
  assert.equal(read(dir, "intent.txt"), "intent bytes\n");
  assert.equal(git(dir, "ls-files", "intent.txt").trim(), "");
  assert.match(git(dir, "status", "--porcelain=v1"), /^\?\? intent\.txt$/m);
  assert.equal(read(dir, "tracked.txt"), "HEAD\n");
});

test("Discard All: a path that becomes tracked after confirmation changes the signature and is not deleted", (t) => {
  const dir = makeRepo(t);
  write(dir, "tracked.txt", "HEAD\n");
  commitAll(dir, "base");
  write(dir, "new.txt", "new bytes\n");

  const context = discardContext(dir);
  const confirmed = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: true,
  });
  assert.deepEqual(confirmed.delete, ["new.txt"]);

  git(dir, "add", "new.txt");
  const changed = discardContext(dir);
  const revalidated = discardAllPlan(changed.entries, {
    hasHead: changed.hasHead,
    headPaths: changed.headPaths,
    deleteUntracked: true,
  });
  assert.notEqual(revalidated.signature, confirmed.signature);
  assert.equal(revalidated.delete.includes("new.txt"), false);
  assert.equal(revalidated.unstage.includes("new.txt"), true);
  runSteps(dir, revalidated.steps);
  assert.equal(read(dir, "new.txt"), "new bytes\n");
  assert.match(git(dir, "status", "--porcelain=v1"), /^\?\? new\.txt/m);
});

test("Stage All: complete status past 1000, no linked worktree and no gitlink", (t) => {
  const dir = makeRepo(t, "gg-stage-");
  const sub = makeRepo(t, "gg-sub-");
  write(sub, "s.txt", "sub\n");
  commitAll(sub, "sub base");
  write(dir, "base.txt", "base\n");
  commitAll(dir, "base");
  git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor/sub");
  commitAll(dir, "add submodule");
  write(dir, "vendor/sub/s.txt", "dirty submodule\n");
  git(dir, "worktree", "add", "-q", ".worktrees/wt", "-b", "wtbranch");
  for (let i = 0; i < 1005; i += 1) write(dir, `many/f${i}.txt`, `${i}\n`);

  const context = stageContext(dir);
  const plan = stageAllPlan(context.entries, {
    linkedWorktreePrefixes: context.prefixes,
    gitlinks: context.gitlinks,
  });
  assert.equal(plan.add.length, 1005);
  assert.deepEqual(plan.remove, []);
  assert.equal(plan.add.some((path) => path.startsWith(".worktrees/")), false);
  assert.equal(plan.add.includes("vendor/sub"), false);
  assert.equal(plan.steps.length, 11);
  runSteps(dir, plan.steps);

  const cached = git(dir, "diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean);
  assert.equal(cached.filter((path) => path.startsWith("many/")).length, 1005);
  assert.equal(cached.some((path) => path.startsWith(".worktrees/")), false);
  assert.equal(cached.includes("vendor/sub"), false);
  const after = git(dir, "status", "--porcelain=v1");
  assert.match(after, /^ M vendor\/sub$/m);
  assert.match(after, /^\?\? \.worktrees\/$/m);
});

test("Discard All: DA intent-to-add collision blocks and preserves bytes", (t) => {
  const dir = makeRepo(t, "gg-da-");
  write(dir, "original", "HEAD bytes\n");
  commitAll(dir, "base");
  git(dir, "rm", "--quiet", "original");
  write(dir, "original", "user bytes\n");
  git(dir, "add", "-N", "original");
  assert.match(git(dir, "status", "--porcelain=v1"), /^DA original$/m);

  const beforeStatus = statusSnapshot(dir);
  const beforeIndex = git(dir, "ls-files", "--stage", "-z");
  const context = discardContext(dir);
  assert.equal(context.headPaths.has("original"), true);
  const plan = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: true,
  });
  assert.match(plan.blocked, /intent-to-add/);
  assert.deepEqual(plan.steps, []);
  assert.deepEqual(plan.intent, ["original"]);
  assert.equal(plan.intentCollisions.length, 1);
  assert.equal(read(dir, "original"), "user bytes\n");
  assert.equal(statusSnapshot(dir), beforeStatus);
  assert.equal(git(dir, "ls-files", "--stage", "-z"), beforeIndex);
});

test("Discard All: common intent-to-add leaves the index and keeps the bytes", (t) => {
  const dir = makeRepo(t, "gg-intent-");
  write(dir, "tracked.txt", "HEAD\n");
  commitAll(dir, "base");
  write(dir, "intent.txt", "intent bytes\n");
  git(dir, "add", "-N", "intent.txt");
  assert.match(git(dir, "status", "--porcelain=v1"), /^ A intent\.txt$/m);

  const context = discardContext(dir);
  const plan = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    deleteUntracked: false,
  });
  assert.equal(plan.blocked, null);
  assert.deepEqual(plan.intent, ["intent.txt"]);
  assert.deepEqual(plan.steps, [
    ["--literal-pathspecs", "rm", "--cached", "--quiet", "-f", "--", "intent.txt"],
  ]);
  runSteps(dir, plan.steps);
  assert.equal(read(dir, "intent.txt"), "intent bytes\n");
  assert.equal(git(dir, "ls-files", "intent.txt").trim(), "");
  assert.match(git(dir, "status", "--porcelain=v1"), /^\?\? intent\.txt$/m);
});

test("Stage All: a tracked deletion replaced by a nested repository never becomes a gitlink", (t) => {
  const dir = makeRepo(t, "gg-delete-dir-");
  write(dir, "ancestor", "HEAD file\n");
  commitAll(dir, "base");
  rmSync(join(dir, "ancestor"));
  const nested = join(dir, "ancestor", "nested");
  mkdirSync(nested, { recursive: true });
  git(nested, "init", "-q", "-b", "main");
  git(nested, "config", "user.name", "Git Graph Test");
  git(nested, "config", "user.email", "git-graph@example.test");
  writeFileSync(join(nested, "n.txt"), "nested repo\n");
  git(nested, "add", "n.txt");
  git(nested, "commit", "-qm", "nested");
  assert.match(git(dir, "status", "--porcelain=v1", "--untracked-files=all"), /^ D ancestor$/m);
  assert.match(git(dir, "status", "--porcelain=v1", "--untracked-files=all"), /^\?\? ancestor\/nested\/$/m);

  const context = stageContext(dir);
  const plan = stageAllPlan(context.entries, {
    linkedWorktreePrefixes: context.prefixes,
    gitlinks: context.gitlinks,
  });
  assert.deepEqual(plan.add, []);
  assert.deepEqual(plan.remove, ["ancestor"]);
  assert.deepEqual(plan.steps[0], [
    "--literal-pathspecs",
    "rm",
    "--cached",
    "--quiet",
    "--",
    "ancestor",
  ]);
  runSteps(dir, plan.steps);

  assert.doesNotMatch(git(dir, "ls-files", "--stage"), /^160000 /m);
  assert.equal(git(dir, "ls-files", "ancestor").trim(), "");
  assert.equal(git(dir, "ls-files", "ancestor/nested").trim(), "");
  assert.match(git(dir, "diff", "--cached", "--name-only"), /^ancestor$/m);
  assert.match(git(dir, "status", "--porcelain=v1", "--untracked-files=all"), /^D  ancestor$/m);
  assert.match(git(dir, "status", "--porcelain=v1", "--untracked-files=all"), /^\?\? ancestor\/nested\/$/m);
});

test("Discard All dialog is bound to the repository and machine it opened on", (t) => {
  const first = makeRepo(t, "gg-dialog-a-");
  const second = makeRepo(t, "gg-dialog-b-");
  const dialog = { root: first, on: "machine-a" };
  assert.equal(discardDialogMatches(dialog, first, "machine-a"), true);
  assert.equal(discardDialogMatches(dialog, second, "machine-a"), false);
  assert.equal(discardDialogMatches(dialog, first, "machine-b"), false);
  assert.equal(discardDialogMatches(dialog, first, null), false);
  assert.equal(discardDialogMatches(null, first, "machine-a"), false);
});

test("Discard per file: AA restores the real HEAD version", (t) => {
  const dir = makeRepo(t, "gg-aa-");
  write(dir, "base.txt", "base\n");
  commitAll(dir, "base");
  git(dir, "checkout", "-qb", "theirs");
  write(dir, "both.txt", "theirs\n");
  commitAll(dir, "theirs");
  git(dir, "checkout", "-q", "main");
  write(dir, "both.txt", "ours\n");
  commitAll(dir, "ours");
  const merge = gitMaybeFail(dir, "merge", "theirs");
  assert.notEqual(merge.code, 0);

  const context = discardContext(dir);
  const entry = context.entries.find((item) => item.path === "both.txt");
  assert.equal(entry.xy, "AA");
  assert.equal(context.headPaths.has("both.txt"), true);
  const args = discardFileArgs(entry.path, workingTreeState(entry.xy), {
    inHead: context.headPaths.has(entry.path),
  });
  assert.equal(args.deletes, false);
  runSteps(dir, [args.args]);
  assert.equal(read(dir, "both.txt"), "ours\n");
  assert.equal(git(dir, "status", "--porcelain=v1").trim(), "");
});

test("Discard per file: AU asks HEAD instead of trusting the porcelain letter", (t) => {
  const dir = makeRepo(t, "gg-au-");
  write(dir, "base.txt", "base\n");
  mkdirSync(join(dir, "d"));
  write(dir, "d/x", "x\n");
  commitAll(dir, "base");
  git(dir, "checkout", "-qb", "theirs");
  write(dir, "d/x", "theirs\n");
  commitAll(dir, "theirs");
  git(dir, "checkout", "-q", "main");
  git(dir, "rm", "-q", "d/x");
  write(dir, "d", "ours file\n");
  commitAll(dir, "ours");
  const merge = gitMaybeFail(dir, "merge", "theirs");
  assert.notEqual(merge.code, 0);

  const context = discardContext(dir);
  const entry = context.entries.find((item) => item.xy === "AU");
  assert.ok(entry, "directory/file conflict emits an AU entry");
  // HEAD has our file at `d`, not at the renamed `d~HEAD`: the real HEAD
  // lookup must decide to delete instead of restoring a path HEAD lacks.
  assert.equal(context.headPaths.has(entry.path), false);
  const args = discardFileArgs(entry.path, entry.state, {
    inHead: context.headPaths.has(entry.path),
  });
  assert.equal(args.deletes, true);
  runSteps(dir, [args.args]);
  assert.equal(existsSync(join(dir, entry.path)), false);
});

test("Unstage: AM before the first commit keeps the bytes currently on disk", (t) => {
  const dir = makeRepo(t, "gg-unborn-");
  write(dir, "am.txt", "first staged bytes\n");
  git(dir, "add", "am.txt");
  write(dir, "am.txt", "current bytes\n");
  assert.match(git(dir, "status", "--porcelain=v1"), /^AM am\.txt$/m);

  runSteps(dir, [unstageArgs("am.txt", false)]);
  assert.equal(read(dir, "am.txt"), "current bytes\n");
  assert.match(git(dir, "status", "--porcelain=v1"), /^\?\? am\.txt$/m);
});

test("Unstage All: AM before the first commit keeps every byte on disk", (t) => {
  const dir = makeRepo(t, "gg-unborn-all-");
  write(dir, "am.txt", "staged\n");
  write(dir, "second.txt", "second\n");
  git(dir, "add", "am.txt", "second.txt");
  write(dir, "am.txt", "current\n");
  runSteps(dir, [unstageAllArgs(false)]);
  assert.equal(read(dir, "am.txt"), "current\n");
  assert.equal(read(dir, "second.txt"), "second\n");
  assert.equal(git(dir, "status", "--porcelain=v1").split("\n").filter(Boolean).length, 2);
});

test("Diff commands: Staged Changes is HEAD→index and Changes is index→worktree", (t) => {
  const dir = makeRepo(t, "gg-diff-");
  write(dir, "a.txt", "base\n");
  commitAll(dir, "base");
  write(dir, "a.txt", "staged\n");
  git(dir, "add", "a.txt");
  write(dir, "a.txt", "working\n");

  const staged = git(dir, ...worktreeDiffArgs("a.txt", { side: "staged", hasHead: true }));
  assert.match(staged, /^-base$/m);
  assert.match(staged, /^\+staged$/m);
  assert.doesNotMatch(staged, /working/);

  const unstaged = git(dir, ...worktreeDiffArgs("a.txt", { side: "unstaged" }));
  assert.match(unstaged, /^-staged$/m);
  assert.match(unstaged, /^\+working$/m);
  assert.doesNotMatch(unstaged, /^-base$/m);
});

test("Batch discard: nested worktree and gitlink are excluded even with the delete toggle on", (t) => {
  const dir = makeRepo(t, "gg-nested-");
  const sub = makeRepo(t, "gg-nested-sub-");
  write(sub, "s.txt", "sub\n");
  commitAll(sub, "sub base");
  write(dir, "tracked.txt", "HEAD\n");
  commitAll(dir, "base");
  git(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "vendor/sub");
  commitAll(dir, "add submodule");
  write(dir, "vendor/sub/s.txt", "dirty\n");
  git(dir, "worktree", "add", "-q", ".worktrees/wt", "-b", "wtbranch");
  write(dir, "normal.txt", "delete me\n");
  write(dir, "tracked.txt", "modified\n");

  const context = discardContext(dir);
  const plan = discardAllPlan(context.entries, {
    hasHead: context.hasHead,
    headPaths: context.headPaths,
    linkedWorktreePrefixes: context.prefixes,
    gitlinks: context.gitlinks,
    deleteUntracked: true,
  });
  assert.equal(plan.blocked, null);
  assert.deepEqual(plan.delete, ["normal.txt"]);
  assert.equal(plan.delete.includes("vendor/sub"), false);
  assert.equal(plan.excluded.some((path) => path.startsWith(".worktrees/")), true);
  runSteps(dir, plan.steps);
  assert.equal(existsSync(join(dir, "normal.txt")), false);
  assert.equal(existsSync(join(dir, "vendor/sub/s.txt")), true);
  assert.equal(existsSync(join(dir, ".worktrees/wt")), true);
  assert.equal(read(dir, "tracked.txt"), "HEAD\n");
  // The gitlink is still present in the index; it was never deleted.
  assert.match(git(dir, "ls-files", "--stage", "vendor/sub"), /^160000 /m);
});
