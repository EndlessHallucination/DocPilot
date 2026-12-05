/**
 * scripts/build-cli.mjs
 *
 * Builds the agent-skill folder:
 *
 *   dist-skill/docpilot/
 *     scripts/docpilot.mjs        one self-contained ES module (core + pdf.js + worker)
 *     assets/cmaps/ standard_fonts/ wasm/   pdf.js data files
 *     assets/fonts/               the export font + its licence (OFL)
 *     THIRD_PARTY_LICENSES.txt    licences of every package inside the bundle
 *
 * The buyer needs Node and nothing else: no npm install, no network.
 *
 * ⚠ Not minified, on purpose. The marketplace runs a security scan and a manual
 * review; readable code is what lets a reviewer see there are no network calls.
 */

import { build } from "vite";
import { cp, mkdir, readFile, readdir, rm, writeFile, chmod } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist-skill", "docpilot");
const pdfjsDir = join(root, "node_modules", "pdfjs-dist");

await rm(out, { recursive: true, force: true });

// preview's install hint pins the canvas version pdf.js was built and tested
// against, read here rather than hand-maintained.
const canvasVersion = JSON.parse(
    await readFile(join(root, "node_modules", "@napi-rs", "canvas", "package.json"), "utf8"),
).version;

const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));

const result = await build({
    define: {
        __CANVAS_VERSION__: JSON.stringify(canvasVersion),
        __DOCPILOT_VERSION__: JSON.stringify(version),
    },
    configFile: false,
    root,
    logLevel: "warn",
    publicDir: false, // the app's public/ is not the skill's; assets are copied below
    resolve: {
        // Exact match only: subpath imports (the worker) name their build already.
        alias: [{ find: /^pdfjs-dist$/, replacement: join(pdfjsDir, "legacy/build/pdf.mjs") }],
    },
    ssr: { noExternal: true, target: "node" },
    build: {
        ssr: join(root, "src/cli/docpilot.ts"),
        outDir: join(out, "scripts"),
        emptyOutDir: true,
        target: "node22",
        minify: false,
        sourcemap: false,
        rolldownOptions: {
            output: { format: "esm", entryFileNames: "docpilot.mjs", codeSplitting: false },
        },
    },
});

// --- shebang, so `./docpilot.mjs` works as well as `node docpilot.mjs` -------
const entry = join(out, "scripts", "docpilot.mjs");
const code = await readFile(entry, "utf8");
if (!code.startsWith("#!")) await writeFile(entry, "#!/usr/bin/env node\n" + code);
await chmod(entry, 0o755);

// --- assets ------------------------------------------------------------------
const assets = join(out, "assets");
// ⚠ quickjs-eval.* is left out: it is pdf.js's sandbox for JavaScript embedded
// IN a PDF, which docpilot never enables (scripting is a viewer feature). It
// does nothing here except put a file named "eval" in front of a security
// review. The other wasm decodes images (JPX, JBIG2) and colour profiles, and
// each has a pure-JS fallback beside it.
const leaveOut = (src) => !/quickjs/i.test(src);
for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
    await cp(join(pdfjsDir, dir), join(assets, dir), { recursive: true, filter: leaveOut });
}
await cp(join(root, "public", "fonts"), join(assets, "fonts"), { recursive: true });

// --- licences of what was actually bundled ---------------------------------
const outputs = Array.isArray(result) ? result.flatMap((r) => r.output) : result.output;
const moduleIds = outputs.flatMap((chunk) => chunk.moduleIds ?? Object.keys(chunk.modules ?? {}));

const packages = new Set();
for (const id of moduleIds) {
    const parts = relative(root, id).split(sep);
    const at = parts.lastIndexOf("node_modules");
    if (at === -1) continue;
    const name = parts[at + 1].startsWith("@") ? `${parts[at + 1]}/${parts[at + 2]}` : parts[at + 1];
    packages.add(join(...parts.slice(0, at + 1), name));
}

const sections = [];
for (const pkgDir of [...packages].sort()) {
    const abs = join(root, pkgDir);
    const pkg = JSON.parse(await readFile(join(abs, "package.json"), "utf8"));
    const licenceFile = (await readdir(abs)).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
    const text = licenceFile ? await readFile(join(abs, licenceFile), "utf8") : `License: ${pkg.license}`;
    sections.push(`${pkg.name}@${pkg.version} (${pkg.license})\n${"-".repeat(60)}\n${text.trim()}\n`);
}
await writeFile(
    join(out, "THIRD_PARTY_LICENSES.txt"),
    "docpilot bundles the following packages.\n\n" + sections.join("\n\n") +
    "\n\nThe export font (assets/fonts/NotoSansHebrew-Regular.ttf) is licensed under " +
    "the SIL Open Font License; see assets/fonts/OFL.txt.\n",
);

if (!existsSync(entry)) throw new Error("build produced no docpilot.mjs");
console.log(`built ${relative(root, out)} — ${packages.size} bundled packages`);
