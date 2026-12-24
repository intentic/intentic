import { join } from "node:path";
import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { StepContext } from "../../store/evolution/state-steps.js";
import { memoryProviderRefusalStore } from "../provider-refusals.js";
import type { LedgerRefusal } from "../refusal-ends.js";
import { refusalEndsStep } from "./refusal-ends-step.js";
import { refusalLedgerStep } from "./refusal-ledger-step.js";

// What an older build left on file is given the end it was believed to, so nothing refused before the update reads open
// for want of one, and the models its plans were refused move onto the one ledger.

const at = (name: string): string => join(HISTORY_ROOT, name);
const LEDGER = at("provider-refusals.json");
const RETIRED = at("model-refusals.json");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

// `files` as the step reads them: each a value written as JSON, or a string as it stands.
const contextOver = (files: Record<string, unknown>): StepContext => ({
    roots: { workspace: WORKSPACE_ROOT, history: HISTORY_ROOT, auth: join(HISTORY_ROOT, "auth") },
    read: async (path) => (path in files ? (typeof files[path] === "string" ? files[path] : JSON.stringify(files[path])) : undefined),
    list: async () => [],
    kind: async (path) => (path in files ? "file" : undefined),
});
const planned = async (files: Record<string, unknown>) => {
    const plan = await refusalEndsStep.plan(contextOver(files));
    const text = plan?.writes.get(LEDGER);
    const ledger: Record<string, LedgerRefusal> | undefined = text === undefined ? undefined : JSON.parse(text);
    return { plan, ledger };
};

test("writes on each refusal the end an older build would have worked out for it", async () => {
    const filed = Date.now() - HOUR;
    const base = { at: filed, message: "no" };
    const { ledger, plan } = await planned({
        [LEDGER]: {
            "claude:limit:a:opus": { ...base, kind: "limit", account: "a", model: "opus" },
            "claude:entitlement:b:": { ...base, kind: "entitlement", account: "b" },
            "cursor:limit:c:composer-2.5": { ...base, kind: "limit", account: "c", model: "composer-2.5" },
            // Keyed as the first releases did, by the provider alone.
            devin: { ...base, kind: "limit", message: "Your weekly usage quota has been exhausted." },
        },
    });
    expect(Object.entries(ledger ?? {}).map(([key, refusal]) => [key, (refusal.until ?? 0) - filed])).toEqual([
        ["claude:limit:a:opus", 7 * DAY],
        ["claude:entitlement:b:", DAY],
        ["cursor:limit:c:composer-2.5", 2 * HOUR],
        ["devin", 7 * DAY],
    ]);
    expect(plan?.changes).toEqual(["writes when it ends on 4 refusal(s) in the refusal ledger"]);
});

// A bench filed at its `until`, days ahead (before 2026-10-21), would be believed that much longer than any other.
test("dates a refusal filed in the future from now", async () => {
    const before = Date.now();
    const { ledger } = await planned({ [LEDGER]: { "cursor:entitlement:a:": { at: before + 5 * DAY, kind: "entitlement", message: "no", account: "a" } } });
    const until = ledger?.["cursor:entitlement:a:"]?.until ?? 0;
    expect(until).toBeGreaterThanOrEqual(before + DAY);
    expect(until).toBeLessThanOrEqual(Date.now() + DAY);
});

test("files each model a plan was refused in the ledger, for no account and what is left of its day, and deletes the old file", async () => {
    const filed = Date.now() - 20 * HOUR;
    const revoked: LedgerRefusal = { at: filed, kind: "auth", message: "revoked", account: "b", until: filed + 7 * DAY };
    const { ledger, plan } = await planned({
        [RETIRED]: {
            // A model's own id can hold a colon: only the first one splits the key.
            "kimi:kimi-k3": { at: filed, message: "not on your plan" },
            "openrouter:vendor/model:free": { at: filed, message: "not on your plan" },
            // Neither a provider nor a model to file it for.
            ":nameless": { at: filed, message: "?" },
            "kimi:": { at: filed, message: "?" },
        },
        [LEDGER]: { "claude:auth:b:": revoked },
    });
    expect(plan?.writes.has(RETIRED)).toBe(true);
    expect(plan?.writes.get(RETIRED)).toBeUndefined();
    expect(ledger).toEqual({
        "kimi:plan::kimi-k3": { at: filed, kind: "plan", message: "not on your plan", model: "kimi-k3", until: filed + DAY },
        "openrouter:plan::vendor/model:free": { at: filed, kind: "plan", message: "not on your plan", model: "vendor/model:free", until: filed + DAY },
        "claude:auth:b:": revoked,
    });
    // As the ledger serves it: off the provider's catalog, and against no account.
    const store = memoryProviderRefusalStore({ kimi: [ledger?.["kimi:plan::kimi-k3"]].filter((entry) => entry !== undefined) });
    expect(await store.offPlan("kimi")).toMatchObject([{ model: "kimi-k3", until: filed + DAY }]);
    expect(await store.onFile()).toEqual({});
});

test("keeps what the ledger already holds for a model over the old file's copy of it", async () => {
    const newer = { at: Date.now() - HOUR, kind: "plan", message: "newer", model: "kimi-k3", until: Date.now() + 23 * HOUR };
    const { ledger, plan } = await planned({ [RETIRED]: { "kimi:kimi-k3": { at: 1, message: "older" } }, [LEDGER]: { "kimi:plan::kimi-k3": newer } });
    expect(plan?.writes.has(RETIRED)).toBe(true);
    // Nothing on it changed, so it is not rewritten.
    expect(ledger).toBeUndefined();
});

// A field a newer build put on an entry, or an entry of a kind this one does not know, is not this step's to lose.
test("leaves what it cannot read as it stands, field or entry", async () => {
    const unknown = { at: 1, kind: "something-newer", message: "?" };
    const { ledger } = await planned({
        [LEDGER]: { "cursor:entitlement:a:": { at: Date.now(), kind: "entitlement", message: "no", account: "a", actor: "ada@example.com" }, "cursor:something-newer:a:": unknown },
    });
    expect(ledger?.["cursor:entitlement:a:"]).toMatchObject({ actor: "ada@example.com", until: expect.any(Number) });
    expect(ledger?.["cursor:something-newer:a:"]).toEqual(unknown as never);
});

// The store sets an unreadable file aside itself; written over here, everything on it would be gone.
test("never writes over a ledger it cannot read, and lets the old file go", async () => {
    for (const unreadable of ["{ torn", "[]"]) {
        const { plan } = await planned({ [LEDGER]: unreadable, [RETIRED]: { "kimi:kimi-k3": { at: Date.now(), message: "not on your plan" } } });
        expect([...(plan?.writes ?? [])]).toEqual([[RETIRED, undefined]]);
    }
});

test("has nothing to do on its own output, on an empty history, or on an old file already gone", async () => {
    const { ledger } = await planned({ [RETIRED]: { "kimi:kimi-k3": { at: Date.now(), message: "not on your plan" } } });
    expect(Object.keys(ledger ?? {})).toEqual(["kimi:plan::kimi-k3"]);
    expect(await refusalEndsStep.plan(contextOver({ [LEDGER]: ledger }))).toBeUndefined();
    expect(await refusalEndsStep.plan(contextOver({}))).toBeUndefined();
});

// Steps run in the order of their ids: what the older fold files is filed with no end, and is dated the same boot.
test("runs after the step that folds the older copies into the ledger", () => {
    expect([refusalEndsStep.id, refusalLedgerStep.id].toSorted()).toEqual([refusalLedgerStep.id, refusalEndsStep.id]);
});
