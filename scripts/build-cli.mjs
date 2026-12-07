/**
 * scripts/build-cli.mjs
 *
 * Builds the agent-skill folder:
 *
 *   dist-skill/docpilot/
 *     package.json, package-lock.json   the libraries the buyer installs
 *     scripts/docpilot.mjs              launcher
 *     scripts/cli/, scripts/core/       our code, one .js file per source file
 *     assets/fonts/                     the export font + its licence (OFL)
 *
 * ⚠ NOTHING BUNDLED, NOTHING COMPILED TO BINARY, on purpose. The marketplace
 * reviews every file: it rejected a bundle with the libraries inside it, and the
 * .wasm files. Third-party code is declared in skill/package.json instead.
 */

import { execFileSync } from "node:child_process";
import { chmod, cp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "dist-skill", "docpilot");
const scripts = join(out, "scripts");
const json = async (...path) => JSON.parse(await readFile(join(root, ...path), "utf8"));

// The tests run against the repo's node_modules, so what they prove only holds
// if the buyer is told to install those same versions.
const skillPackage = await json("skill", "package.json");
const pinned = { ...skillPackage.dependencies, "@napi-rs/canvas": skillPackage.config.canvasVersion };
for (const [name, wanted] of Object.entries(pinned)) {
    const { version } = await json("node_modules", name, "package.json");
    if (version !== wanted) {
        throw new Error(`skill/package.json pins ${name}@${wanted}, but ${version} is installed here.`);
    }
}
if (skillPackage.version !== (await json("package.json")).version) {
    throw new Error("skill/package.json and package.json have different versions.");
}

await rm(out, { recursive: true, force: true });
execFileSync(
    join(root, "node_modules", ".bin", "tsc"),
    ["-p", join(root, "tsconfig.skill.json"), "--outDir", scripts],
    { cwd: root, stdio: "inherit" },
);

// Node needs the legacy pdf.js build; the web app, which shares core/, does not.
// So the sources say "pdfjs-dist" and only the skill's copy is rewritten.
for (const file of await readdir(scripts, { recursive: true })) {
    if (!file.endsWith(".js")) continue;
    const path = join(scripts, file);
    const code = await readFile(path, "utf8");
    await writeFile(path, code.replace(/(from\s+)"pdfjs-dist"/g, '$1"pdfjs-dist/legacy/build/pdf.mjs"'));
}

await cp(join(root, "skill", "docpilot.mjs"), join(scripts, "docpilot.mjs"));
await chmod(join(scripts, "docpilot.mjs"), 0o755);
for (const file of ["package.json", "package-lock.json"]) {
    await cp(join(root, "skill", file), join(out, file));
}
await cp(join(root, "public", "fonts"), join(out, "assets", "fonts"), { recursive: true });

console.log(`built ${relative(root, out)}`);
