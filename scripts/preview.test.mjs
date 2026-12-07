/**
 * scripts/preview.test.mjs — part of `npm run test:cli`
 *
 * `docpilot preview` against the built skill. Inside the repo @napi-rs/canvas
 * resolves from node_modules, so rendering works; the "not installed" path is
 * tested by running a copy of the skill outside the repo, as a buyer would
 * have it before the optional install.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installSkill } from "./install-skill.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skill = join(root, "dist-skill", "docpilot");
const script = join(skill, "scripts", "docpilot.mjs");
const fixture = join(root, "test_pdf.pdf");

function run(args, { node = [], entry = script, cwd = root } = {}) {
    const r = spawnSync(process.execPath, [...node, entry, ...args], { cwd, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const sha = JSON.parse(run(["extract", fixture]).stdout).sha256;

const VALUES = [
    { ref: "p1l20f0", check: true },                          // page 1
    { ref: "p1l14f1", text: "123456782" },                    // page 1
    { ref: "p2l10f0", anchor: "מס' סניף", text: "800" },      // page 2
];

async function withDir(fn) {
    const dir = await mkdtemp(join(tmpdir(), "docpilot-preview-"));
    try {
        return await fn(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

async function valuesFile(dir, values) {
    const path = join(dir, "values.json");
    await writeFile(path, JSON.stringify({ sha256: sha, values }));
    return path;
}

/** Width and height from a PNG's IHDR chunk; throws if it isn't a PNG. */
async function pngSize(path) {
    const b = await readFile(path);
    assert.deepEqual([...b.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${path} is a PNG`);
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

test("preview with values renders only the pages that get a value, as images only", () =>
    withDir(async (dir) => {
        const out = join(dir, "images");
        const r = run(["preview", fixture, await valuesFile(dir, VALUES), "--out", out]);
        assert.equal(r.code, 0, r.stderr);

        const report = JSON.parse(r.stdout);
        assert.equal(report.ok, true);
        assert.deepEqual(
            report.images.map((i) => [i.page, i.values]),
            [[1, [0, 1]], [2, [2]]],
        );
        assert.deepEqual(report.placements.map((p) => p.status), ["exact", "exact", "estimated"]);
        assert.match(report.legend, /green = exact, amber = estimated/);

        // A4 at 2×: 595.28 × 841.89 pt → ceil(1190.56) × ceil(1683.78).
        for (const image of report.images) assert.deepEqual(await pngSize(image.path), [1191, 1684]);
        assert.deepEqual((await readdir(out)).sort(), ["page-1.png", "page-2.png"], "no PDF written");
    }));

test("preview without values renders every page of the blank form", () =>
    withDir(async (dir) => {
        const r = run(["preview", fixture, "--out", dir]);
        assert.equal(r.code, 0, r.stderr);
        const report = JSON.parse(r.stdout);
        assert.deepEqual(report.images.map((i) => i.page), [1, 2, 3]);
        assert.equal(report.placements, undefined);
    }));

test("--pages picks pages and rejects ones the form doesn't have", () =>
    withDir(async (dir) => {
        const r = run(["preview", fixture, "--out", dir, "--pages", "2"]);
        assert.equal(r.code, 0, r.stderr);
        assert.deepEqual(JSON.parse(r.stdout).images.map((i) => i.page), [2]);

        const bad = run(["preview", fixture, "--out", dir, "--pages", "9"]);
        assert.equal(bad.code, 1);
        assert.match(bad.stderr, /No page 9 — the form has 3/);

        assert.equal(run(["preview", fixture, "--out", dir, "--pages", "one"]).code, 2);
        assert.equal(run(["preview", fixture]).code, 2, "--out is required");
    }));

test("a value that can't be placed: images still render, exit 1, report says why", () =>
    withDir(async (dir) => {
        const values = [...VALUES, { ref: "p1l20f0", text: "text on a checkbox" }];
        const r = run(["preview", fixture, await valuesFile(dir, values), "--out", join(dir, "img")]);
        assert.equal(r.code, 1);
        const report = JSON.parse(r.stdout);
        assert.equal(report.ok, false);
        assert.equal(report.images.length, 2);
        assert.match(report.placements[3].problem, /is a checkbox/);
    }));

test("without @napi-rs/canvas: exit 3 with the pinned install command; extract still works", () =>
    withDir(async (dir) => {
        // realpath: macOS's tmpdir is a symlink (/var → /private/var), and the
        // hint names the folder as the running script sees it — the real one.
        const copy = join(await realpath(dir), "docpilot");
        await cp(skill, copy, { recursive: true });
        installSkill(copy);
        const entry = join(copy, "scripts", "docpilot.mjs");

        const r = run(["preview", fixture, "--out", join(dir, "img")], { entry, cwd: dir });
        assert.equal(r.code, 3, r.stderr);
        assert.equal(r.stdout, "");

        const version = JSON.parse(
            await readFile(join(root, "node_modules/@napi-rs/canvas/package.json"), "utf8"),
        ).version;
        assert.ok(
            r.stderr.includes(`npm install --prefix "${copy}" @napi-rs/canvas@${version}`),
            `install hint names this skill folder and the pinned version:\n${r.stderr}`,
        );
        assert.match(r.stderr, /Ask before installing/);

        assert.equal(run(["extract", fixture], { entry, cwd: dir }).code, 0);
    }));

test("preview makes no network requests", () =>
    withDir(async (dir) => {
        const r = run(
            ["preview", fixture, await valuesFile(dir, VALUES), "--out", dir],
            { node: ["--import", join(root, "scripts", "no-network.mjs")] },
        );
        assert.equal(r.code, 0, r.stderr);
    }));
