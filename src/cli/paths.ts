/**
 * cli/paths.ts
 *
 * Where things are once installed:
 *
 *   <skill>/
 *     package.json            version and declared dependencies
 *     scripts/docpilot.mjs    launcher
 *     scripts/cli/*.js        this folder, compiled one file per source file
 *     scripts/core/*.js
 *     assets/fonts/           the export font
 *     node_modules/           installed by the buyer
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Relative to the COMPILED file, <skill>/scripts/cli/paths.js. */
export const SKILL_DIR = fileURLToPath(new URL("../../", import.meta.url));

export const ASSETS_DIR = join(SKILL_DIR, "assets");

export const SKILL_PACKAGE = JSON.parse(
    readFileSync(join(SKILL_DIR, "package.json"), "utf8"),
) as { version: string; config: { canvasVersion: string } };

/** The installed pdf.js, wherever npm put it. Its data files are read from there. */
export const PDFJS_DIR = join(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"), "..");
