// Shared, read-only view of the tutor's configuration, for tools and hooks other than md-log.
//
// Layers, later wins:
//   .claude/learn.example.json   committed template
//   .claude/learn.defaults.json  optional, committed only in a personal (private) copy of the
//                                repo: your settings, so a fresh clone needs no setup
//   .claude/learn.json           local, git-ignored: settings plus runtime state
//
// `topicsRoot` may start with `~`, so one defaults file works on any computer.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
}

export function loadConfig(projectDir = PROJECT_DIR) {
  const dir = path.join(projectDir, ".claude");
  return {
    ...readJson(path.join(dir, "learn.example.json")),
    ...readJson(path.join(dir, "learn.defaults.json")),
    ...readJson(path.join(dir, "learn.json")),
  };
}

export function expandHome(p) {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

export function topicsRoot(cfg, projectDir = PROJECT_DIR) {
  return path.resolve(projectDir, expandHome(cfg.topicsRoot || "topics"));
}
