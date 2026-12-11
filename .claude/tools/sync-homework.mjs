#!/usr/bin/env node
// Pull new or changed homework files from GitHub into the vault, and rebuild each source's index.
//
//   node .claude/tools/sync-homework.mjs [subject]
//
// Sources are listed under `homework` in the config (see learn-config.mjs):
//   "homework": [{
//     "subject": "math",                    short name; pass it to sync only this source
//     "covers":  "calculus, limits, ...",   what topics count as this class (read by the tutor)
//     "repo":    "owner/name",              GitHub repo holding the homework (private is fine)
//     "branch":  "main",
//     "path":    "hw",                      folder in that repo
//     "dest":    "Inputs/math/hw"           folder under topicsRoot to copy into
//   }]
//
// Only files under `path` are fetched (no clone, so large files elsewhere in the repo, such as a
// textbook in Git LFS, are never downloaded). A file is re-downloaded only when its Git blob hash
// differs from the local copy. Each `dest` gets an INDEX.md: one row per assignment, built from
// `*.manifest.json` files next to the files when the repo has them, otherwise a file list.
//
// It also indexes the other material you drop into the subject's folder by hand (the folder that
// holds `dest`, e.g. Inputs/math/): problem sets, notes, topic lists. That folder gets a
// MATERIALS.md listing each file with its date, and files added since the last sync are reported
// as new (a hidden .sync-seen.json there remembers what was already seen).
//
// It also makes the project's Inputs/ a symlink to <topicsRoot>/Inputs, so material in the vault
// is reachable from the repo without ever being committed (Inputs is git-ignored).
//
// Needs the GitHub CLI (`gh`), logged in. On a network or auth failure it prints a warning and
// exits 0, so the session goes on with what is already in the vault.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PROJECT_DIR, loadConfig, topicsRoot } from "./learn-config.mjs";

const say = (msg) => console.log(`sync-homework: ${msg}`);
const cfg = loadConfig();
const root = topicsRoot(cfg);
const only = process.argv[2];
const sources = (cfg.homework || []).filter((s) => !only || s.subject === only);
if (!sources.length) {
  say(only ? `no homework source named "${only}" in the config.` : "no homework sources configured.");
  process.exit(0);
}

// --- project Inputs/ -> <topicsRoot>/Inputs ----------------------------------
const inputsDir = path.join(root, "Inputs");
const link = path.join(PROJECT_DIR, "Inputs");
fs.mkdirSync(inputsDir, { recursive: true });
try {
  const st = fs.lstatSync(link);
  if (!st.isSymbolicLink()) {
    say(`${link} is a real folder, not a link to ${inputsDir}; left it alone.`);
  } else if (path.resolve(PROJECT_DIR, fs.readlinkSync(link)) !== inputsDir) {
    fs.unlinkSync(link);
    fs.symlinkSync(inputsDir, link);
  }
} catch {
  if (path.resolve(inputsDir) !== path.resolve(link)) fs.symlinkSync(inputsDir, link);
}

// --- sync each source --------------------------------------------------------
const gh = (args) =>
  execFileSync("gh", args, { maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const errText = (e) =>
  e.code === "ENOENT" ? "the GitHub CLI (gh) is not installed" : e.stderr?.toString().trim() || e.message;
const blobSha = (buf) => createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");

for (const src of sources) {
  const { subject = "homework", repo, branch = "main", path: srcPath = "hw" } = src;
  const dest = path.join(root, src.dest || path.join("Inputs", subject, "hw"));
  fs.mkdirSync(dest, { recursive: true });

  let tree = null;
  try {
    tree = JSON.parse(gh(["api", `repos/${repo}/git/trees/${branch}?recursive=1`]).toString()).tree;
  } catch (e) {
    say(`${subject}: could not reach ${repo} (${errText(e)}). Using the files already in ${dest}.`);
  }

  const added = [];
  const updated = [];
  const prefix = srcPath.replace(/\/+$/, "") + "/";
  for (const t of tree || []) {
    if (t.type !== "blob" || !t.path.startsWith(prefix)) continue;
    const rel = t.path.slice(prefix.length);
    if (rel.includes("/") || rel.startsWith(".")) continue; // top level of the folder only
    const local = path.join(dest, rel);
    const exists = fs.existsSync(local);
    if (exists && blobSha(fs.readFileSync(local)) === t.sha) continue;
    try {
      const buf = gh(["api", "-H", "Accept: application/vnd.github.raw",
        `repos/${repo}/contents/${encodeURI(t.path)}?ref=${branch}`]);
      fs.writeFileSync(local, buf);
      (exists ? updated : added).push(rel);
    } catch (e) {
      say(`${subject}: failed to download ${t.path}: ${errText(e)}`);
    }
  }

  const count = writeIndex(dest, src);
  const main = (l) => l.filter((n) => !n.endsWith(".json")).join(", ") || "none";
  say(`${subject}: ${count} assignments in ${dest}. New: ${main(added)}. Updated: ${main(updated)}.`);

  const subjectDir = path.dirname(dest);
  if (path.resolve(subjectDir) !== path.resolve(root) && path.resolve(subjectDir) !== path.resolve(inputsDir)) {
    const fresh = indexMaterials(subjectDir, dest, subject);
    say(`${subject}: other material in ${subjectDir} listed in MATERIALS.md. New since last sync: ${fresh.join(", ") || "none"}.`);
  }
}

function indexMaterials(dir, hwDir, subject) {
  const stateFile = path.join(dir, ".sync-seen.json");
  let seen = null;
  try { seen = JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch {}
  const files = fs.readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && !d.name.startsWith(".") && d.name !== "MATERIALS.md")
    .filter((d) => path.join(dir, d.name) !== hwDir)
    .map((d) => ({ name: d.name, mtime: fs.statSync(path.join(dir, d.name)).mtime }))
    .sort((a, b) => b.mtime - a.mtime);
  // First run: no record yet, so count anything from the last 7 days as new.
  const weekAgo = Date.now() - 7 * 864e5;
  const fresh = files.filter((f) => (seen ? !seen.includes(f.name) : f.mtime >= weekAgo)).map((f) => f.name);
  const cell = (s) => String(s).replace(/\|/g, "\\|");
  const day = (d) => d.toISOString().slice(0, 10);
  fs.writeFileSync(path.join(dir, "MATERIALS.md"), `# ${subject} material

Files added to this folder by hand (problem sets, notes, topic lists), newest first. Homework from
GitHub is in [${path.basename(hwDir)}/INDEX.md](${encodeURI(path.basename(hwDir))}/INDEX.md).
Generated by \`.claude/tools/sync-homework.mjs\`. Rewritten on every sync; do not edit.

| Added or changed | File |
|---|---|
${files.map((f) => `| ${day(f.mtime)} | [${cell(f.name)}](${encodeURI(f.name)})${fresh.includes(f.name) ? " **new**" : ""} |`).join("\n")}
`);
  fs.writeFileSync(stateFile, JSON.stringify(files.map((f) => f.name), null, 1));
  return fresh;
}

function writeIndex(dir, src) {
  const files = fs.readdirSync(dir).filter((f) => f !== "INDEX.md" && !f.startsWith(".")).sort();
  const manifests = files.filter((f) => f.endsWith(".manifest.json"));
  const rows = [];
  const notes = [];
  let count;
  const cell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

  if (manifests.length) {
    count = manifests.length;
    for (const f of manifests) {
      let m;
      try { m = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { continue; }
      const file = path.basename(m.output || f.replace(".manifest.json", ".pdf"));
      const sections = (m.sections || [])
        .map((s) => `${s.section}${s.title ? ` (${s.title})` : ""}: ${(s.problems || []).join(", ")}`)
        .join("; ");
      rows.push(`| ${cell(m.due)} | ${cell(m.assignment || file)} | ${cell(sections)} | [file](${encodeURI(file)}) |`);
      const text = (m.source_text || "").trim();
      if (text) notes.push(`### ${m.assignment || file} (due ${m.due || "?"})\n\n${text.split("\n").map((l) => `> ${l}`).join("\n")}`);
    }
  } else {
    count = files.length;
    for (const f of files) rows.push(`| | ${cell(f)} | | [file](${encodeURI(f)}) |`);
  }

  fs.writeFileSync(path.join(dir, "INDEX.md"), `# ${src.subject || "Homework"} index

Generated by \`.claude/tools/sync-homework.mjs\` from ${src.repo}/${src.path || "hw"}. Rewritten on every sync; do not edit.
Last sync: ${new Date().toISOString()}

| Due | Assignment | Sections: problems | File |
|---|---|---|---|
${rows.join("\n")}
${notes.length ? `\n## Assignment text, with teacher notes\n\n${notes.join("\n\n")}\n` : ""}`);
  return count;
}
