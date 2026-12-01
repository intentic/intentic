import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { REPO_CHECKS_FILE, type RepoCheck, type SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { declarationOf } from "./repo-checks.js";

// A workspace whose own repository declares `checks`, written where repo-checks.ts reads them, and the owner's answer
// adopting that declaration as it stands: what `adoptedChecks` holds in settings once the owner switched it on. Touches
// the disk, so only an integration suite imports it.
export const declareAdoptedChecks = (root: string, checks: readonly RepoCheck[]): SandboxSettings["adoptedChecks"] => {
    const file = join(root, REPO_CHECKS_FILE);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ checks }));
    return { root: declarationOf("root", checks).fingerprint };
};
