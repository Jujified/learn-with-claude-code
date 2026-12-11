#!/usr/bin/env node
// autosync: keep a personal copy of this repo in step across computers. Opt-in.
//
//   node .claude/hooks/autosync.mjs start   (SessionStart)
//   node .claude/hooks/autosync.mjs end     (SessionEnd)
//
// Does nothing unless `"autoSync": true` is set in the config (normally in
// .claude/learn.defaults.json of a private copy). When on, and the checkout is on the sync branch
// (`autoSyncBranch`, default "main") with an `origin` remote:
//   start  commits anything left uncommitted, pulls with rebase, pushes
//   end    commits every change to files git doesn't ignore, pushes
// So edits made in a session on one computer are on GitHub when the session ends, and the next
// session on any computer starts from them.
//
// Use it only with a repo you own, ideally private: every change in the working tree is committed
// and pushed without asking. Git-ignored files (learn.json, Inputs/, topics/) are never touched.
// Failures print a warning and exit 0; they never block the session.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PROJECT_DIR, loadConfig } from "../tools/learn-config.mjs";

const mode = process.argv[2];
const cfg = loadConfig();
if (!cfg.autoSync || !["start", "end"].includes(mode)) process.exit(0);

const say = (msg) => console.log(`autosync: ${msg}`);
const git = (...args) =>
  execFileSync("git", args, {
    cwd: PROJECT_DIR,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    timeout: 25000,
  }).toString().trim();
const errText = (e) => e.stderr?.toString().trim().split("\n").pop() || e.message;

try {
  const gitDir = git("rev-parse", "--absolute-git-dir");
  const busy = ["MERGE_HEAD", "rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD"]
    .some((f) => fs.existsSync(path.join(gitDir, f)));
  const branch = git("branch", "--show-current");
  const want = cfg.autoSyncBranch || "main";
  if (busy) { say("a merge or rebase is in progress; skipped."); process.exit(0); }
  if (branch !== want) { say(`on branch "${branch}", not "${want}"; skipped.`); process.exit(0); }
  git("remote", "get-url", "origin");

  const commitPending = (why) => {
    git("add", "-A");
    const files = git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
    if (!files.length) return 0;
    const list = files.slice(0, 5).join(", ") + (files.length > 5 ? ` (+${files.length - 5} more)` : "");
    git("commit", "-q", "-m", `Auto-sync from ${os.hostname().replace(/\.local$/, "")}: ${list}`, "-m", why);
    return files.length;
  };

  const committed = commitPending(
    mode === "start" ? "Changes left uncommitted by an earlier session." : "Changes made during a session.",
  );

  let pulled = 0;
  if (mode === "start") {
    const before = git("rev-parse", "HEAD");
    try {
      git("pull", "--rebase", "-q", "origin", want);
    } catch (e) {
      try { git("rebase", "--abort"); } catch {}
      say(`pull failed (${errText(e)}); working from the local copy. Resolve with \`git pull --rebase\`.`);
      process.exit(0);
    }
    pulled = Number(git("rev-list", "--count", `${before}..HEAD`));
  }

  let pushed = false;
  try {
    const ahead = Number(git("rev-list", "--count", `origin/${want}..HEAD`));
    if (ahead > 0) { git("push", "-q", "origin", `HEAD:${want}`); pushed = true; }
  } catch (e) {
    say(`push failed (${errText(e)}); the commits stay local until the next sync.`);
  }

  const parts = [];
  if (pulled) parts.push(`pulled ${pulled} commit(s)`);
  if (committed) parts.push(`committed ${committed} changed file(s)`);
  if (pushed) parts.push("pushed to origin");
  if (parts.length) say(parts.join(", ") + ".");
} catch (e) {
  say(`skipped (${errText(e)}).`);
}
process.exit(0);
