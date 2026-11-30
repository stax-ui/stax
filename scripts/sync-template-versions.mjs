#!/usr/bin/env node
/**
 * Sync @stax-ui/* dependency versions in create-stax-ui templates with the
 * current workspace versions.
 *
 * Reads the version field from each workspace @stax-ui package, then walks
 * every package.json under packages/create-stax-ui/templates/ and rewrites
 * matching @stax-ui/* entries under `dependencies` and `devDependencies`
 * to `^MAJOR.MINOR.PATCH`.
 *
 * Run as part of the release flow (after `changeset version`) so generated
 * project scaffolds always reference the most recently bumped versions.
 *
 * Idempotent: re-running on already-synced files is a no-op.
 */

import { readFile, writeFile, readdir, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(__filename));

const PACKAGES_DIR = join(repoRoot, "packages");
const TEMPLATES_DIR = join(
  repoRoot,
  "packages",
  "create-stax-ui",
  "templates",
);

/**
 * Read every workspace package.json under packages/ and return a map of
 * { "@stax-ui/<name>": "1.2.3" } for those that publish under @stax-ui/*.
 */
const readWorkspaceVersions = async () => {
  const entries = await readdir(PACKAGES_DIR);
  const versions = {};

  for (const entry of entries) {
    const pkgPath = join(PACKAGES_DIR, entry, "package.json");
    let raw;
    try {
      raw = await readFile(pkgPath, "utf8");
    } catch {
      continue; // not every dir has a package.json
    }
    const pkg = JSON.parse(raw);
    if (typeof pkg.name === "string" && pkg.name.startsWith("@stax-ui/")) {
      versions[pkg.name] = pkg.version;
    }
  }

  return versions;
};

/**
 * Rewrite @stax-ui/* entries in a deps object to ^version. Mutates input.
 * Returns true if anything changed.
 */
const rewriteDepsBlock = (deps, versions) => {
  if (!deps || typeof deps !== "object") return false;
  let changed = false;
  for (const name of Object.keys(deps)) {
    if (!name.startsWith("@stax-ui/")) continue;
    const target = versions[name];
    if (!target) continue; // unknown @stax-ui package — leave alone
    const desired = `^${target}`;
    if (deps[name] !== desired) {
      deps[name] = desired;
      changed = true;
    }
  }
  return changed;
};

/**
 * Find every package.json under templates/, rewrite @stax-ui/* deps to
 * pinned-to-workspace versions, and write back. Returns the list of
 * files that were updated.
 */
const syncTemplates = async (versions) => {
  const updated = [];
  const templateDirs = await readdir(TEMPLATES_DIR);

  for (const dir of templateDirs) {
    const templatePath = join(TEMPLATES_DIR, dir);
    const info = await stat(templatePath);
    if (!info.isDirectory()) continue;

    const pkgPath = join(templatePath, "package.json");
    let raw;
    try {
      raw = await readFile(pkgPath, "utf8");
    } catch {
      continue; // not every template has a package.json (e.g. base/)
    }

    const pkg = JSON.parse(raw);
    const depsChanged = rewriteDepsBlock(pkg.dependencies, versions);
    const devDepsChanged = rewriteDepsBlock(pkg.devDependencies, versions);

    if (!depsChanged && !devDepsChanged) continue;

    // Preserve trailing newline if present in original.
    const trailingNewline = raw.endsWith("\n") ? "\n" : "";
    await writeFile(
      pkgPath,
      JSON.stringify(pkg, null, 2) + trailingNewline,
      "utf8",
    );
    updated.push(pkgPath);
  }

  return updated;
};

/**
 * Bump the `create-stax-ui` package's own version by one patch level.
 * Called after templates changed so the CLI actually republishes on the
 * next `changeset publish` — otherwise the fixed templates never leave
 * the workspace.
 *
 * Why this is needed: `create-stax-ui` doesn't declare `@stax-ui/*` as
 * regular dependencies (the deps live inside the *templates*, which are
 * shipped as data), so changesets has no way to know that a bump to
 * `@stax-ui/dom` should also republish the CLI. Without an explicit
 * bump the CLI's tarball on npm keeps shipping stale template deps.
 */
const bumpCreateStaxUi = async () => {
  const pkgPath = join(PACKAGES_DIR, "create-stax-ui", "package.json");
  const raw = await readFile(pkgPath, "utf8");
  const pkg = JSON.parse(raw);
  const parts = String(pkg.version).split(".");
  if (parts.length !== 3 || parts.some((p) => !/^\d+$/.test(p))) {
    throw new Error(
      `[sync-template-versions] create-stax-ui has non-semver version "${pkg.version}"; refusing to auto-bump.`,
    );
  }
  const previous = pkg.version;
  parts[2] = String(Number(parts[2]) + 1);
  pkg.version = parts.join(".");

  const trailingNewline = raw.endsWith("\n") ? "\n" : "";
  await writeFile(
    pkgPath,
    JSON.stringify(pkg, null, 2) + trailingNewline,
    "utf8",
  );
  return { previous, next: pkg.version, path: pkgPath };
};

/**
 * Prepend a `## <version>` entry to create-stax-ui's CHANGELOG.md so the
 * changesets GitHub Action can locate it when generating the release PR
 * body. Without an entry, `getChangelogEntry(changelog, version)` can't
 * find `## <version>` and falls back to including the whole file in the
 * PR description — which is what produced the "old entries from months
 * ago" surface in release PRs.
 */
const appendChangelogEntry = async (version) => {
  const changelogPath = join(PACKAGES_DIR, "create-stax-ui", "CHANGELOG.md");
  const raw = await readFile(changelogPath, "utf8");

  const entry = `## ${version}\n\n### Patch Changes\n\n- Sync templates with latest workspace versions.\n`;

  const headerMatch = raw.match(/^# Changelog\s*\n+/);
  const [before, after] = headerMatch
    ? [raw.slice(0, headerMatch[0].length), raw.slice(headerMatch[0].length)]
    : ["# Changelog\n\n", raw];

  await writeFile(changelogPath, `${before}${entry}\n${after}`, "utf8");
  return changelogPath;
};

const main = async () => {
  const versions = await readWorkspaceVersions();
  const known = Object.entries(versions);

  if (known.length === 0) {
    console.error("[sync-template-versions] No @stax-ui/* packages found");
    process.exit(1);
  }

  console.log("[sync-template-versions] Workspace versions:");
  for (const [name, ver] of known) {
    console.log(`  ${name} @ ${ver}`);
  }

  const updated = await syncTemplates(versions);

  if (updated.length === 0) {
    console.log("[sync-template-versions] All templates already in sync.");
    return;
  }

  console.log(
    `[sync-template-versions] Updated ${updated.length} template package.json file(s):`,
  );
  for (const file of updated) {
    console.log(`  ${file.replace(repoRoot + "/", "")}`);
  }

  const bumped = await bumpCreateStaxUi();
  console.log(
    `[sync-template-versions] Bumped create-stax-ui ${bumped.previous} → ${bumped.next} so the next publish ships the updated templates.`,
  );

  await appendChangelogEntry(bumped.next);
  console.log(
    `[sync-template-versions] Prepended ## ${bumped.next} entry to create-stax-ui/CHANGELOG.md.`,
  );
};

main().catch((err) => {
  console.error("[sync-template-versions] Failed:", err);
  process.exit(1);
});
