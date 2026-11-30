#!/usr/bin/env node
/**
 * Replace symlinks under templates/ with real copies before `pnpm pack`
 * runs (prepack), and restore them to symlinks after packing (postpack).
 *
 * Why this exists: each template's public/styles.css is a symlink to
 * templates/base/public/styles.css so edits in base/ show up everywhere
 * during dev. The npm registry rejects any tarball containing a symlink
 * with "Symbolic link is not allowed" (HTTP 415), so the symlinks have
 * to become real files for publishing and then flip back after.
 *
 * Usage:
 *   node scripts/manage-template-symlinks.mjs           # materialize
 *   node scripts/manage-template-symlinks.mjs --restore # restore
 *
 * Idempotent — materializing an already-materialized tree or restoring
 * an already-restored tree is a no-op.
 */

import { readFile, writeFile, symlink, lstat, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const packageRoot = dirname(dirname(__filename));

// Known symlinks under templates/. Each entry pairs a working-copy
// symlink with the target it points to, relative to the symlink's own
// directory (the same form symlink() expects).
const SYMLINKS = [
  {
    link: "templates/spa/public/styles.css",
    target: "../../base/public/styles.css",
  },
  {
    link: "templates/ssg/public/styles.css",
    target: "../../base/public/styles.css",
  },
  {
    link: "templates/ssr/public/styles.css",
    target: "../../base/public/styles.css",
  },
];

const absolutize = (relPath) => join(packageRoot, relPath);

const isSymlink = async (path) => {
  try {
    const stat = await lstat(path);
    return stat.isSymbolicLink();
  } catch {
    return false;
  }
};

const materialize = async ({ link, target }) => {
  const linkPath = absolutize(link);
  if (!(await isSymlink(linkPath))) return false;
  // Resolve the target relative to the symlink's directory so we read
  // the real file, not whatever the symlink would resolve to from CWD.
  const targetPath = join(dirname(linkPath), target);
  const content = await readFile(targetPath);
  await unlink(linkPath);
  await writeFile(linkPath, content);
  return true;
};

const restore = async ({ link, target }) => {
  const linkPath = absolutize(link);
  if (await isSymlink(linkPath)) return false;
  await unlink(linkPath);
  await symlink(target, linkPath);
  return true;
};

const main = async () => {
  const mode = process.argv.includes("--restore") ? "restore" : "materialize";
  const action = mode === "restore" ? restore : materialize;

  const changed = [];
  for (const entry of SYMLINKS) {
    if (await action(entry)) changed.push(entry.link);
  }

  if (changed.length === 0) {
    console.log(`[manage-template-symlinks] ${mode}: nothing to do.`);
    return;
  }

  console.log(`[manage-template-symlinks] ${mode}:`);
  for (const path of changed) console.log(`  ${path}`);
};

main().catch((err) => {
  console.error("[manage-template-symlinks] Failed:", err);
  process.exit(1);
});
