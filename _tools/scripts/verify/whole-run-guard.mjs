#!/usr/bin/env node
// node _tools/scripts/verify/whole-run-guard.mjs <test|typecheck|verify|vue-typecheck>: the first step of the root
// `test`, `typecheck` and `verify` scripts and of every vue-tsc package's `typecheck`. From an agent's shell it exits 2
// before any work, naming the scoped command instead: several conversations share the machine, and one whole-repository
// run (or one full vue-tsc of the editor, 6.8 GB) can take all of its memory. CI, turbo's own tasks and
// INTENTIC_FULL_RUN=1 pass through.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const OVERRIDE = "INTENTIC_FULL_RUN";
export const KINDS = ["test", "typecheck", "verify", "vue-typecheck"];

// An empty variable counts as unset, as `${VAR:-}` reads it; `CI=false` and `CI=0` say no CI.
const set = (value) => value !== undefined && value !== "" && value !== "0" && value !== "false";

/**
 * Why this run is refused, or undefined when it may go ahead. Refused only from an agent shell
 * (INTENTIC_AGENT_SESSION), outside CI, outside a task turbo started (it sets TURBO_HASH for each), without the override.
 * `pkg` is the package a vue-typecheck belongs to.
 */
export const refusal = (kind, env, pkg = "@intentic/<pkg>") => {
    if (!set(env.INTENTIC_AGENT_SESSION) || set(env.CI) || set(env.TURBO_HASH) || set(env[OVERRIDE])) {
        return undefined;
    }
    const scoped = {
        test: `pnpm --filter @intentic/<pkg> test <path>`,
        typecheck: `pnpm --filter @intentic/<pkg> typecheck (a Vue package: lsp diag --changed)`,
        verify: `pnpm --filter @intentic/<pkg> test <path>, then pnpm --filter @intentic/<pkg> typecheck (a Vue package: lsp diag --changed)`,
        "vue-typecheck": `lsp diag --changed`,
    }[kind];
    const what = kind === "vue-typecheck" ? `pnpm --filter ${pkg} typecheck is vue-tsc over the whole package` : `pnpm ${kind} runs the whole repository`;
    const again = kind === "vue-typecheck" ? `pnpm --filter ${pkg} typecheck` : `pnpm ${kind}`;
    return (
        `${what}, which can take this machine's memory from every conversation sharing it.\n` +
        `Run what you changed: ${scoped}. CI runs the rest. Asked for the full run: ${OVERRIDE}=1 ${again}`
    );
};

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [kind] = process.argv.slice(2);
    if (!KINDS.includes(kind)) {
        process.stderr.write(`usage: whole-run-guard.mjs <${KINDS.join("|")}>\n`);
        process.exit(2);
    }
    // pnpm names the package whose script this is; read its manifest only when run some other way.
    const pkg = kind === "vue-typecheck" ? (process.env.npm_package_name ?? JSON.parse(readFileSync("package.json", "utf8")).name) : undefined;
    const why = refusal(kind, process.env, pkg);
    if (why !== undefined) {
        process.stderr.write(`${why}\n`);
        process.exit(2);
    }
}
