#!/usr/bin/env node
/**
 * Starts DocPilot (scripts/cli/docpilot.js). If its libraries are not installed
 * yet, says how to install them and exits 3 instead of printing a stack trace.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// join(…, ".") drops the trailing separator: on Windows, \" would break the quoting.
const skill = join(fileURLToPath(new URL("..", import.meta.url)), ".");
const require = createRequire(import.meta.url);
const { dependencies } = require("../package.json");

const missing = Object.keys(dependencies).filter((name) => {
    try {
        require.resolve(name);
        return false;
    } catch {
        return true;
    }
});

if (missing.length > 0) {
    process.stderr.write(
        `docpilot: not installed yet: ${missing.join(", ")}.\n` +
        "Installing downloads these libraries from registry.npmjs.org. Ask before installing. " +
        `To install them once, run:\n  npm ci --omit=optional --ignore-scripts --prefix "${skill}"\n`,
    );
    process.exitCode = 3;
} else {
    await import("./cli/docpilot.js");
}
