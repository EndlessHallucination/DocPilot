/**
 * Installs a copy of the skill's libraries exactly as SKILL.md tells the buyer
 * to. Used by the tests and by package-skill, on copies outside the repo, where
 * the repo's node_modules can't cover for a missing declaration.
 */
import { execFileSync } from "node:child_process";

export function installSkill(skillDir) {
    execFileSync(
        "npm",
        ["ci", "--omit=optional", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", "--prefix", skillDir],
        { stdio: ["ignore", "ignore", "inherit"], shell: process.platform === "win32" },
    );
}
