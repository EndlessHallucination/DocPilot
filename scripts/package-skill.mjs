/**
 * scripts/package-skill.mjs — `npm run package:skill`
 *
 * Builds the CLI, adds skill/SKILL.md and skill/references/, and zips the lot
 * with SKILL.md at the ROOT of the archive — the marketplace's requirement:
 *
 *   dist-skill/docpilot-<version>.zip
 *     SKILL.md
 *     references/values.md
 *     scripts/docpilot.mjs
 *     assets/…
 *     THIRD_PARTY_LICENSES.txt
 *
 * Then it proves the zip: unpacks it somewhere else and runs the skill's own
 * workflow from there — extract, dry run, write with the approval code. A zip
 * that only LOOKS right (SKILL.md nested a folder down, an asset missing) is
 * exactly what passes a glance and fails on a buyer's machine.
 *
 * skill/LISTING.md is the marketplace page text; it is not packaged.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bundle = join(root, "dist-skill", "docpilot");
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const zipPath = join(root, "dist-skill", `docpilot-${version}.zip`);

function fail(message) {
    console.error(`package-skill: ${message}`);
    process.exit(1);
}

// --- build -------------------------------------------------------------------
execFileSync(process.execPath, [join(root, "scripts", "build-cli.mjs")], { stdio: "inherit" });
await cp(join(root, "skill", "SKILL.md"), join(bundle, "SKILL.md"));
await cp(join(root, "skill", "references"), join(bundle, "references"), { recursive: true });

// --- validate SKILL.md ---------------------------------------------------------
const skillMd = await readFile(join(bundle, "SKILL.md"), "utf8");
const front = /^---\n([\s\S]*?)\n---\n/.exec(skillMd);
if (!front) fail("SKILL.md has no frontmatter block.");

const field = (key) => new RegExp(`^${key}:\\s*(.+)$`, "m").exec(front[1])?.[1].trim();
const name = field("name");
const description = field("description");

if (!name || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) {
    fail(`frontmatter "name" must be lowercase words joined by hyphens, ≤ 64 chars (got "${name}").`);
}
if (!description) fail(`frontmatter "description" is missing.`);
if (description.length > 1024) fail(`"description" is ${description.length} chars; the limit is 1024.`);
if (/[<>]/.test(description)) fail(`"description" must not contain < or >.`);

// Every relative link in SKILL.md must exist in the package.
for (const [, target] of skillMd.matchAll(/\]\(([^)#]+)\)/g)) {
    if (/^[a-z]+:/i.test(target)) continue;
    if (!existsSync(join(bundle, target))) fail(`SKILL.md links to ${target}, which isn't in the package.`);
}

// --- zip -----------------------------------------------------------------------
await rm(zipPath, { force: true });
// From INSIDE the folder, so SKILL.md is at the archive root. -X drops macOS
// extended attributes; .DS_Store is excluded.
execFileSync("zip", ["-r", "-X", "-q", zipPath, ".", "-x", "*.DS_Store"], { cwd: bundle });

// --- prove it --------------------------------------------------------------------
const listing = execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" }).split("\n");
for (const required of ["SKILL.md", "references/values.md", "scripts/docpilot.mjs", "assets/fonts/NotoSansHebrew-Regular.ttf", "THIRD_PARTY_LICENSES.txt"]) {
    if (!listing.includes(required)) fail(`${required} is not at its place in the zip.`);
}

const scratch = await mkdtemp(join(tmpdir(), "docpilot-zip-"));
try {
    execFileSync("unzip", ["-q", zipPath, "-d", join(scratch, "skill")]);
    const cli = join(scratch, "skill", "scripts", "docpilot.mjs");
    const form = join(root, "test_pdf.pdf");
    const run = (...args) => {
        const r = spawnSync(process.execPath, [cli, ...args], { cwd: scratch, encoding: "utf8" });
        if (r.status !== 0) fail(`unzipped skill: docpilot ${args[0]} exited ${r.status}\n${r.stderr}`);
        return JSON.parse(r.stdout);
    };

    const fields = run("extract", form);
    if (fields.summary.lines !== 124) fail(`unzipped skill read ${fields.summary.lines} lines, expected 124.`);

    const values = join(scratch, "values.json");
    await writeFile(values, JSON.stringify({
        sha256: fields.sha256,
        values: [{ ref: "p1l20f0", check: true }, { ref: "p1l14f1", text: "123456782" }],
    }));
    const plan = run("fill", form, values);
    const done = run("fill", form, values, "--out", join(scratch, "filled.pdf"), "--approve", plan.approvalCode);
    if (!done.output || !existsSync(done.output)) fail("unzipped skill did not write the filled PDF.");
} finally {
    await rm(scratch, { recursive: true, force: true });
}

const mb = ((await stat(zipPath)).size / 1024 / 1024).toFixed(1);
console.log(`packaged ${zipPath.slice(root.length + 1)} — ${mb} MB, skill "${name}", verified from a clean unzip`);
