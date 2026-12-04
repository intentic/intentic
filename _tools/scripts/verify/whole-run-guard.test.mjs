// Pins when a whole-repository run or a full vue-tsc is refused: only from an agent shell, never in CI, never inside a
// turbo task, never with the override, and what the refusal tells the agent to run instead.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { packages } from "../../checks/lib/repo.mjs";
import { KINDS, OVERRIDE, refusal } from "./whole-run-guard.mjs";

const AGENT = { INTENTIC_AGENT_SESSION: "e2dead5b" };

test("an agent shell is refused every kind of run, with the scoped command and the override named", () => {
    for (const kind of KINDS) {
        const why = refusal(kind, AGENT, "@intentic/web");
        assert.ok(why !== undefined, kind);
        assert.match(why, new RegExp(`${OVERRIDE}=1 pnpm `), kind);
    }
    assert.match(refusal("test", AGENT), /pnpm --filter @intentic\/<pkg> test <path>/);
    assert.match(refusal("typecheck", AGENT), /pnpm --filter @intentic\/<pkg> typecheck/);
    assert.match(refusal("typecheck", AGENT), /lsp diag --changed/);
    assert.match(refusal("verify", AGENT), /pnpm --filter @intentic\/<pkg> test <path>/);
    assert.match(refusal("vue-typecheck", AGENT, "@intentic/web"), /lsp diag --changed/);
    assert.match(refusal("vue-typecheck", AGENT, "@intentic/web"), new RegExp(`${OVERRIDE}=1 pnpm --filter @intentic/web typecheck`));
});

test("CI, a turbo task, the override and a shell that is no agent's all go ahead", () => {
    for (const kind of KINDS) {
        assert.equal(refusal(kind, {}), undefined, `${kind}: no agent session`);
        assert.equal(refusal(kind, { ...AGENT, CI: "true" }), undefined, `${kind}: CI`);
        assert.equal(refusal(kind, { ...AGENT, TURBO_HASH: "3f2a9c" }), undefined, `${kind}: under turbo`);
        assert.equal(refusal(kind, { ...AGENT, [OVERRIDE]: "1" }), undefined, `${kind}: overridden`);
    }
});

test("an empty or explicitly false variable counts as unset", () => {
    assert.equal(refusal("typecheck", { INTENTIC_AGENT_SESSION: "" }), undefined);
    assert.ok(refusal("typecheck", { ...AGENT, CI: "false" }) !== undefined);
    assert.ok(refusal("typecheck", { ...AGENT, CI: "" }) !== undefined);
    assert.ok(refusal("typecheck", { ...AGENT, TURBO_HASH: "" }) !== undefined);
    assert.ok(refusal("typecheck", { ...AGENT, [OVERRIDE]: "0" }) !== undefined);
});

const here = dirname(fileURLToPath(import.meta.url));
const run = (env) =>
    spawnSync(process.execPath, [join(here, "whole-run-guard.mjs"), "typecheck"], {
        encoding: "utf8",
        env: { PATH: process.env.PATH, ...env },
    });

test("run as a script it exits 2 with the message when refused, 0 and silent otherwise", () => {
    const refused = run(AGENT);
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /lsp diag --changed/);
    const allowed = run({ ...AGENT, [OVERRIDE]: "1" });
    assert.equal(allowed.status, 0);
    assert.equal(allowed.stderr, "");
});

// The scripts that start a whole run begin with the guard, so it refuses before the prepass or turbo does any work.
test("the root test, typecheck and verify scripts each start with the guard", () => {
    const { scripts } = JSON.parse(readFileSync(join(here, "../../../package.json"), "utf8"));
    for (const kind of ["test", "typecheck", "verify"]) {
        assert.ok(scripts[kind].startsWith(`node _tools/scripts/verify/whole-run-guard.mjs ${kind} && `), kind);
    }
});

// A Vue package added later is held to the same rule: its typecheck is minutes and gigabytes, so it starts with the guard.
test("every workspace package whose typecheck is vue-tsc starts it with the guard", () => {
    const vue = packages.filter(({ pkg }) => /\bvue-tsc\b/.test(pkg.scripts?.typecheck ?? ""));
    assert.ok(vue.length > 0);
    for (const { name, dir, pkg } of vue) {
        const guard = relative(dir, join(here, "whole-run-guard.mjs")).split(sep).join("/");
        assert.ok(pkg.scripts.typecheck.startsWith(`node ${guard} vue-typecheck && `), `${name}: typecheck does not start with node ${guard} vue-typecheck`);
    }
});
