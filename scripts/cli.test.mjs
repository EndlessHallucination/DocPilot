/**
 * scripts/cli.test.mjs — `npm run test:cli`
 *
 * Tests the BUILT skill (dist-skill/docpilot), run as a subprocess exactly as an
 * agent would run it. Not the TypeScript sources: what ships is the compiled
 * folder, and that is where import paths and asset paths can break.
 *
 * Fixture numbers match src/copilot/verify.ts's Node baseline for test_pdf.pdf.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { installSkill } from "./install-skill.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skill = join(root, "dist-skill", "docpilot");
const fixture = join(root, "test_pdf.pdf");

function run(args, { cwd = root, script = join(skill, "scripts", "docpilot.mjs"), node = [] } = {}) {
    const r = spawnSync(process.execPath, [...node, script, ...args], { cwd, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("extract: fixture matches the known baseline", () => {
    const r = run(["extract", fixture]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, "", "stderr must be silent on success");

    const out = JSON.parse(r.stdout);
    assert.equal(out.docpilot, 1);
    assert.equal(out.pages, 3);
    assert.equal(out.readable, true);

    const perPage = [1, 2, 3].map((p) => out.lines.filter((l) => l.page === p).length);
    assert.deepEqual(perPage, [52, 48, 24]);

    const cells = out.lines.flatMap((l) => l.fields ?? []).filter((f) => f.kind === "cells");
    assert.deepEqual(cells.map((f) => f.count).sort((a, b) => a - b), [6, 9, 9, 9, 9]);
    assert.equal(out.summary.lines, out.lines.length);
});

test("extract: fingerprint is the file's sha256", async () => {
    const out = JSON.parse(run(["extract", fixture]).stdout);
    const expected = createHash("sha256").update(await readFile(fixture)).digest("hex");
    assert.equal(out.sha256, expected);
});

test("extract: no coordinates or other unlisted keys reach the output", () => {
    const out = JSON.parse(run(["extract", fixture]).stdout);
    const lineKeys = new Set(["id", "page", "text", "fields", "unreliableText"]);
    const fieldKeys = new Set(["ref", "kind", "count", "label"]);
    for (const line of out.lines) {
        for (const k of Object.keys(line)) assert.ok(lineKeys.has(k), `line key "${k}"`);
        for (const f of line.fields ?? []) {
            for (const k of Object.keys(f)) assert.ok(fieldKeys.has(k), `field key "${k}"`);
        }
    }
});

test("extract: output is deterministic (fill depends on stable refs)", () => {
    assert.equal(run(["extract", fixture]).stdout, run(["extract", fixture]).stdout);
});

test("extract makes no network requests", () => {
    const blocker = join(root, "scripts", "no-network.mjs");
    const r = run(["extract", fixture], { node: ["--import", blocker] });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).summary.lines, 124);
});

test("extract --out writes the file and keeps stdout empty", async () => {
    const dir = await mkdtemp(join(tmpdir(), "docpilot-"));
    try {
        const target = join(dir, "fields.json");
        const r = run(["extract", fixture, "--out", target]);
        assert.equal(r.code, 0, r.stderr);
        assert.equal(r.stdout, "");
        assert.equal(JSON.parse(await readFile(target, "utf8")).pages, 3);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("the skill ships readable code only: no binaries, no libraries", async () => {
    const files = (await readdir(skill, { recursive: true })).map((f) => f.split(sep).join("/"));
    assert.deepEqual(files.filter((f) => /\.(wasm|node|bcmap)$|node_modules/.test(f)), []);
    for (const file of files.filter((f) => /\.m?js$/.test(f))) {
        const code = await readFile(join(skill, file), "utf8");
        assert.ok(code.length < 40_000, `${file} is too large to be one of our source files`);
        assert.doesNotMatch(code, /https?:\/\//, `${file} contains a URL`);
    }
});

test("without its libraries: exit 3 with the install command", async () => {
    const dir = await mkdtemp(join(tmpdir(), "docpilot-"));
    try {
        await cp(skill, join(dir, "docpilot"), { recursive: true });
        const r = run(["extract", fixture], {
            cwd: dir,
            script: join(dir, "docpilot", "scripts", "docpilot.mjs"),
        });
        assert.equal(r.code, 3, r.stderr);
        assert.equal(r.stdout, "");
        assert.match(r.stderr, /npm ci --omit=optional --ignore-scripts --prefix "/);
        assert.match(r.stderr, /registry\.npmjs\.org\. Ask before installing/);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("the declared dependencies are enough (installed copy runs elsewhere)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "docpilot-"));
    try {
        await cp(skill, join(dir, "docpilot"), { recursive: true });
        await cp(fixture, join(dir, "form.pdf"));
        installSkill(join(dir, "docpilot"));
        const r = run(["extract", "form.pdf"], {
            cwd: dir,
            script: join(dir, "docpilot", "scripts", "docpilot.mjs"),
        });
        assert.equal(r.code, 0, r.stderr);
        // Hebrew must survive: a wrong cmaps path extracts nothing, silently.
        assert.equal(JSON.parse(r.stdout).summary.lines, 124);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("errors: missing file, non-PDF, bad usage", () => {
    const missing = run(["extract", "nope.pdf"]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /^docpilot: No such file: nope\.pdf/);
    assert.equal(missing.stdout, "");

    const notPdf = run(["extract", join(root, "package.json")]);
    assert.equal(notPdf.code, 1);
    assert.match(notPdf.stderr, /is not a PDF/);

    assert.equal(run(["frobnicate", fixture]).code, 2);
    assert.equal(run(["extract"]).code, 2);
    assert.equal(run(["extract", fixture, "--bogus"]).code, 2);
});

test("help and version", () => {
    const help = run([]);
    assert.equal(help.code, 0);
    assert.match(help.stdout, /docpilot extract <form\.pdf>/);
    assert.match(run(["--version"]).stdout, /^\d+\.\d+\.\d+\n$/);
});
