/**
 * scripts/fill.test.mjs — part of `npm run test:cli`
 *
 * `docpilot fill` against the built bundle. The written PDF is read back with
 * pdf.js, so these assert where characters actually LANDED — not just what the
 * report claims.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "dist-skill", "docpilot", "scripts", "docpilot.mjs");
const fixture = join(root, "test_pdf.pdf");

function run(args, node = []) {
    const r = spawnSync(process.execPath, [...node, script, ...args], { cwd: root, encoding: "utf8" });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

const sha = JSON.parse(run(["extract", fixture]).stdout).sha256;

/** Values that are all placeable on the fixture, one per placement path. */
const GOOD = [
    { ref: "p1l20f0", check: true },                               // printed checkbox
    { ref: "p1l14f1", text: "123456782" },                         // comb, digits on an RTL form
    { ref: "p1l14f0", text: "010185" },                            // comb, 6-cell date
    { ref: "p1l12f0", text: "12345678" },                          // dashed leader
    { ref: "p1l14f2", anchor: "שם פרטי", text: "ישראל" },          // header row, by anchor
    { ref: "p2l10f0", anchor: "מס' סניף", text: "800" },           // table header, no comb
    { line: "p2l46", anchor: "תאריך:", text: "05/12/2026" },       // inline blank after a label
    { line: "p1l7", check: true },                                 // no printed box at all
];

async function withDir(fn) {
    const dir = await mkdtemp(join(tmpdir(), "docpilot-fill-"));
    try {
        return await fn(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

/** Dry-run first, as the skill does, and return the approvalCode it prints. */
function approve(valuesPath) {
    const report = JSON.parse(run(["fill", fixture, valuesPath]).stdout);
    assert.ok(report.approvalCode, "a clean dry run prints an approvalCode");
    return report.approvalCode;
}

async function valuesFile(dir, values, overrides = {}) {
    const path = join(dir, "values.json");
    await writeFile(path, JSON.stringify({ sha256: sha, values, ...overrides }));
    return path;
}

/** Text items on a page of a PDF: { str, x, y }. */
async function textItems(pdfPath, pageNumber) {
    const pdfjs = await import(join(root, "node_modules/pdfjs-dist/legacy/build/pdf.mjs"));
    const task = pdfjs.getDocument({
        data: new Uint8Array(await readFile(pdfPath)),
        verbosity: 0,
        cMapUrl: join(root, "node_modules/pdfjs-dist/cmaps/"),
        cMapPacked: true,
    });
    const doc = await task.promise;
    const content = await (await doc.getPage(pageNumber)).getTextContent();
    await task.destroy();
    return content.items
        .filter((i) => "str" in i && i.str.trim() !== "")
        .map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5] }));
}

test("fill without --out is a dry run: full report, nothing written", () =>
    withDir(async (dir) => {
        const r = run(["fill", fixture, await valuesFile(dir, GOOD)]);
        assert.equal(r.code, 0, r.stderr);

        const report = JSON.parse(r.stdout);
        assert.equal(report.dryRun, true);
        assert.equal(report.output, null);
        assert.equal(report.ok, true);
        assert.deepEqual(
            report.placements.map((p) => p.status),
            ["exact", "exact", "exact", "exact", "estimated", "estimated", "estimated", "estimated"],
        );
        assert.match(report.placements[4].how, /^under "שם פרטי"/);
        assert.match(report.placements[6].how, /^after "תאריך:"/);
        assert.match(report.approvalCode, /^[0-9a-f]{8}$/);
    }));

test("fill --out writes a PDF with the values where they belong", () =>
    withDir(async (dir) => {
        const out = join(dir, "filled.pdf");
        const values = await valuesFile(dir, GOOD);
        const r = run(["fill", fixture, values, "--out", out, "--approve", approve(values)]);
        assert.equal(r.code, 0, r.stderr);
        assert.equal(JSON.parse(r.stdout).output, out);

        const before = new Set((await textItems(fixture, 1)).map((i) => `${i.str}@${i.x},${i.y}`));
        const added = (await textItems(out, 1)).filter((i) => !before.has(`${i.str}@${i.x},${i.y}`));

        // ⚠ The comb on this RTL form must read LEFT TO RIGHT: digits keep their
        // order inside Hebrew text. Filled from the right, this would be 287654321.
        const comb = (lo, hi) =>
            added
                .filter((i) => /^\d$/.test(i.str) && i.x >= lo && i.x <= hi && Math.abs(i.y - 559) < 4)
                .sort((a, b) => a.x - b.x)
                .map((i) => i.str)
                .join("");
        assert.equal(comb(138, 280), "123456782", "ID comb");
        assert.equal(comb(29, 138), "010185", "date comb");

        const account = added.find((i) => i.str === "12345678");
        assert.ok(account, "account number drawn");
        assert.ok(account.x > 283 && account.x < 445, "account number sits on its leader (x 283–445)");
    }));

test("one bad value blocks the whole write, and the report says why", () =>
    withDir(async (dir) => {
        const out = join(dir, "filled.pdf");
        const values = [
            ...GOOD,
            { ref: "p1l14f2", text: "no anchor" },
            { ref: "p1l20f0", text: "text on a checkbox" },
            { ref: "p1l14f0", text: "01/01/1985" },
            { ref: "p1l12f0", text: "far too long a value for a seventy-seven point line ".repeat(3) },
            { ref: "p1l14f1", text: "123456782" }, // same field twice
        ];
        const r = run(["fill", fixture, await valuesFile(dir, values), "--out", out, "--approve", "00000000"]);

        assert.equal(r.code, 1);
        assert.equal(existsSync(out), false, "nothing written");
        const report = JSON.parse(r.stdout);
        assert.equal(report.ok, false);
        assert.equal(report.approvalCode, undefined, "no code for a plan with errors");
        assert.equal(report.summary.errors, 5);

        const problems = report.placements.filter((p) => p.status === "error").map((p) => p.problem);
        assert.match(problems[0], /column labels.*"שם משפחה", "שם פרטי"/);
        assert.match(problems[1], /is a checkbox/);
        assert.match(problems[2], /6 cells .* 10 characters.*DDMMYY/);
        assert.match(problems[3], /Too long.*characters fit/);
        assert.match(problems[4], /Same place as value #1/);
    }));

test("values written for another file are refused", () =>
    withDir(async (dir) => {
        const r = run(["fill", fixture, await valuesFile(dir, GOOD, { sha256: "0".repeat(64) })]);
        assert.equal(r.code, 1);
        assert.match(r.stderr, /different file \(sha256 mismatch\)/);
    }));

test("values.json is validated with messages that name the entry", () =>
    withDir(async (dir) => {
        const cases = [
            [[{ ref: "p1l20f0", check: true, colour: "red" }], /values\[0\] has unknown key "colour"/],
            [[{ ref: "p1l20f0", line: "p1l20", check: true }], /values\[0\] needs exactly one of "ref" or "line"/],
            [[{ ref: "p1l12f0" }], /values\[0\] needs exactly one of "text" or "check"/],
            [[{ ref: "p1l20f0", check: false }], /leave unticked boxes out/],
            [[{ line: "p2l46", text: "x", position: "above" }], /position must be "after" or "below"/],
        ];
        for (const [values, message] of cases) {
            const r = run(["fill", fixture, await valuesFile(dir, values)]);
            assert.equal(r.code, 1);
            assert.match(r.stderr, message);
        }
    }));

test("fill never overwrites the original form", () =>
    withDir(async (dir) => {
        const r = run(["fill", fixture, await valuesFile(dir, GOOD), "--out", fixture, "--approve", "x"]);
        assert.equal(r.code, 1);
        assert.match(r.stderr, /never overwrites the original/);
    }));

test("fill makes no network requests", () =>
    withDir(async (dir) => {
        const out = join(dir, "filled.pdf");
        const values = await valuesFile(dir, GOOD);
        const r = run(
            ["fill", fixture, values, "--out", out, "--approve", approve(values)],
            ["--import", join(root, "scripts", "no-network.mjs")],
        );
        assert.equal(r.code, 0, r.stderr);
        assert.ok(existsSync(out));
    }));

test("writing needs the approvalCode of a dry run of exactly these values", () =>
    withDir(async (dir) => {
        const out = join(dir, "filled.pdf");
        const values = await valuesFile(dir, GOOD);
        const code = approve(values);

        const missing = run(["fill", fixture, values, "--out", out]);
        assert.equal(missing.code, 2);
        assert.match(missing.stderr, /--out needs --approve/);

        // A value changed after the plan was shown: refused.
        const changed = [...GOOD];
        changed[1] = { ref: "p1l14f1", text: "999999998" };
        const r = run(["fill", fixture, await valuesFile(dir, changed), "--out", out, "--approve", code]);
        assert.equal(r.code, 1);
        assert.match(r.stderr, /changed since the dry run/);
        assert.equal(existsSync(out), false);

        // A note is commentary, not a value: same code.
        const noted = GOOD.map((v, i) => (i === 0 ? { ...v, note: "age 60+, account 5+ years" } : v));
        assert.equal(approve(await valuesFile(dir, noted)), code);
    }));
