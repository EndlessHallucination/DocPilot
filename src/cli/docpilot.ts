/**
 * cli/docpilot.ts
 *
 * Entry point of the CLI that backs the agent skill. Built into a single file by
 * scripts/build-cli.mjs; runs on the buyer's machine with no network access.
 *
 * Contract with the agent (SKILL.md relies on it):
 *   - stdout carries ONLY the command's result (JSON for extract).
 *   - stderr carries diagnostics, each prefixed "docpilot: ".
 *   - exit 0 = success, 1 = the command failed, 2 = bad usage,
 *     3 = optional feature not installed (preview without @napi-rs/canvas;
 *     stderr carries the install command — ask the person before running it).
 *   - fill prints its report even when a value can't be placed (exit 1), because
 *     the report says which value and why.
 */

// ⚠⚠ MUST STAY THE FIRST IMPORT. core/ imports pdf.js too (extract-geometry
// needs OPS), so whichever import chain reaches pdf.js first decides whether
// DOMMatrix/Path2D exist when it loads. Only the entry's first line is
// guaranteed to win. Inside the repo this can't fail visibly — node_modules has
// a real @napi-rs/canvas — which is why cli.test.mjs runs a copy outside it.
import "./node-env";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { extract, formatExtract } from "./extract";
import { fill, formatFill } from "./fill";
import { preview, PreviewUnavailable } from "./preview";

/** package.json's version, injected by scripts/build-cli.mjs. */
declare const __DOCPILOT_VERSION__: string;
const VERSION = __DOCPILOT_VERSION__;
const MIN_NODE = [22, 13] as const;

const USAGE = `docpilot ${VERSION} — read and fill PDF forms, locally.

Usage:
  docpilot extract <form.pdf> [--out fields.json]
      List every line of the form, in reading order, with the fields detected on
      it (checkbox / cells / writeIn). Prints JSON to stdout, or to --out.

  docpilot fill <form.pdf> <values.json> [--out filled.pdf --approve <code>]
      Place values into the form. Without --out: a dry run that reports where
      each value would go (exact / estimated / error), writes nothing, and
      prints an approvalCode. With --out and that code: writes the filled PDF,
      only if every value could be placed and the values are unchanged.

  docpilot preview <form.pdf> [values.json] --out <dir> [--pages 1,3]
      Render pages to PNG. With values.json: the form as fill would write it,
      each value outlined (green = exact, amber = estimated, #n = values[n]).
      Writes images only, never a PDF. Optional: needs @napi-rs/canvas
      installed next to the skill; exits 3 with the install command if not.

  docpilot --help | --version

Requires Node ${MIN_NODE.join(".")}+. Makes no network requests.`;

class UsageError extends Error {}

/** Assets ship next to the bundle: <skill>/scripts/docpilot.mjs → <skill>/assets. */
function assetsDir(): string {
    return process.env.DOCPILOT_ASSETS ?? fileURLToPath(new URL("../assets/", import.meta.url));
}

function checkNode(): void {
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
        throw new Error(
            `Node ${MIN_NODE.join(".")} or newer is required (found ${process.versions.node}).`,
        );
    }
}

async function readPdf(path: string): Promise<Uint8Array> {
    let bytes: Uint8Array;
    try {
        bytes = new Uint8Array(await readFile(path));
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        throw new Error(code === "ENOENT" ? `No such file: ${path}` : `Cannot read ${path} (${code})`);
    }
    // Cheap sanity check so "not a PDF" doesn't surface as a pdf.js stack trace.
    if (new TextDecoder().decode(bytes.subarray(0, 1024)).indexOf("%PDF-") === -1) {
        throw new Error(`${path} is not a PDF.`);
    }
    return bytes;
}

/** pdf.js errors, translated into something an agent can relay to a person. */
function describe(error: unknown): string {
    const name = (error as { name?: string })?.name;
    if (name === "PasswordException") {
        return "This PDF is password-protected. Ask for an unlocked copy.";
    }
    if (name === "InvalidPDFException") return "This file is damaged or not a valid PDF.";
    return error instanceof Error ? error.message : String(error);
}

function parsePages(raw: string | undefined): number[] | undefined {
    if (raw === undefined) return undefined;
    const pages = raw.split(",").map((p) => Number(p.trim()));
    if (pages.some((p) => !Number.isInteger(p) || p < 1)) {
        throw new UsageError(`--pages takes page numbers like "1,3", got "${raw}".`);
    }
    return pages;
}

async function main(argv: string[]): Promise<void> {
    const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
            out: { type: "string" },
            pages: { type: "string" },
            approve: { type: "string" },
            help: { type: "boolean", short: "h" },
            version: { type: "boolean", short: "v" },
        },
    });

    if (values.version) return void process.stdout.write(VERSION + "\n");
    if (values.help || positionals.length === 0) return void process.stdout.write(USAGE + "\n");

    checkNode();
    const [command, ...rest] = positionals;

    switch (command) {
        case "extract": {
            if (rest.length !== 1) throw new UsageError("extract takes exactly one PDF path.");
            const bytes = await readPdf(rest[0]);
            const text = formatExtract(await extract(bytes, rest[0], assetsDir()));

            if (values.out) {
                await writeFile(values.out, text);
                process.stderr.write(`docpilot: wrote ${values.out}\n`);
            } else {
                process.stdout.write(text);
            }
            return;
        }
        case "fill": {
            if (rest.length !== 2) throw new UsageError("fill takes a PDF path and a values.json path.");
            if (values.out && !values.approve) {
                throw new UsageError(
                    "--out needs --approve <code>: run without --out first, show the plan, and use the approvalCode it prints.",
                );
            }
            const bytes = await readPdf(rest[0]);
            const valuesRaw = await readFile(rest[1], "utf8").catch(() => {
                throw new Error(`Cannot read values file: ${rest[1]}`);
            });
            const report = await fill(rest[0], bytes, valuesRaw, values.out, values.approve, assetsDir());

            process.stdout.write(formatFill(report));
            if (report.output) process.stderr.write(`docpilot: wrote ${report.output}\n`);
            if (!report.ok) {
                process.stderr.write(`docpilot: ${report.summary.errors} value(s) could not be placed; nothing written.\n`);
                process.exitCode = 1;
            }
            return;
        }
        case "preview": {
            if (rest.length < 1 || rest.length > 2) {
                throw new UsageError("preview takes a PDF path and, optionally, a values.json path.");
            }
            if (!values.out) throw new UsageError("preview needs --out <dir> for the images.");
            const bytes = await readPdf(rest[0]);
            const valuesRaw = rest[1] === undefined ? undefined : await readFile(rest[1], "utf8").catch(() => {
                throw new Error(`Cannot read values file: ${rest[1]}`);
            });
            const report = await preview(rest[0], bytes, valuesRaw, values.out, parsePages(values.pages), assetsDir());
            process.stdout.write(JSON.stringify(report, null, 2) + "\n");
            if (!report.ok) {
                // Same convention as fill's dry run: errors are in the report.
                process.stderr.write("docpilot: some values could not be placed; see placements.\n");
                process.exitCode = 1;
            }
            return;
        }
        default:
            throw new UsageError(`Unknown command: ${command}`);
    }
}

main(process.argv.slice(2)).catch((error: unknown) => {
    const usage = error instanceof UsageError || (error as { code?: string })?.code?.startsWith("ERR_PARSE_ARGS");
    process.stderr.write(`docpilot: ${describe(error)}\n`);
    if (usage) process.stderr.write(`Run "docpilot --help" for usage.\n`);
    process.exitCode = usage ? 2 : error instanceof PreviewUnavailable ? 3 : 1;
});
