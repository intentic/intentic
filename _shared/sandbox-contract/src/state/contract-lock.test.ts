import { readFileSync } from "node:fs";
import { join } from "node:path";
import { shrunkSurfaces } from "@intentic/constants/contract-shrink";
import { packageRoot } from "@intentic/constants/node";
import { accessChanges, currentLock, serializeLock } from "./contract-lock.js";

const committedText = (): string => readFileSync(join(packageRoot(import.meta.url), "contract.lock.json"), "utf8");

const ACCESS_MOVED =
    "a route's access moved — run `pnpm --filter @intentic/sandbox-contract lock` and commit contract.lock.json with this change. " +
    "Any change to an existing route's reach (a lower floor, a guest, agent, panel or sync grant, a wider control rung, or a " +
    "tighter one that locks callers out) lands as a `type!:` commit with a `Breaking-Note:` trailer saying who can now reach " +
    "what, or who no longer can.";

// Serializing every schema takes seconds, so the tests share one lock.
let standing: ReturnType<typeof currentLock> | undefined;
const lockNow = (): ReturnType<typeof currentLock> => (standing ??= currentLock());

// contract.lock.json must match the exported schemas; the git-aware half of this check lives in contract-shrink.mjs.
// Needs 30s: serializing ~500 schemas can run past the unit hang detector under load.
test(
    "contract.lock.json matches the schemas this package exports",
    async () => {
        const committed = committedText();
        const current = await lockNow();
        // Named first, so a reach change says which route before the whole-lock diff does.
        expect(accessChanges(committed, serializeLock(current)), ACCESS_MOVED).toEqual([]);
        expect(
            current,
            "the wire contract moved — run `pnpm --filter @intentic/sandbox-contract lock` and commit contract.lock.json with this change. " +
                "If a schema or field was removed or changed (not added), land it as a `type!:` commit with a `Breaking-Note:` trailer " +
                "saying, in the user's words, what stops working and what to do instead.",
        ).toEqual(JSON.parse(committed));
    },
    { timeout: 30_000 },
);

const ROUTE = "POST /system/sync/report";

// The push gate and the landing draft ask for a declared break on what they read as a shrink: a wire no oRPC route
// carries, and any route's reach. A grant a route never declared still has a value in the lock, so granting one is a
// changed value, not growth that passes.
test("a moved wire, a lowered floor and a granted reach each read as a shrink, naming what moved", async () => {
    const base = (await lockNow()) as Record<string, Record<string, unknown>>;
    const moved = structuredClone(base);
    (moved["wire:tunnel"] as { path: string }).path = "/tunnel/v3";
    delete (moved["wire:browser-wire"] as { webTransport?: unknown }).webTransport;
    Object.assign(moved[`access:${ROUTE}`] as object, { floor: "viewer", guest: true });
    expect(shrunkSurfaces(base, moved)).toEqual([
        "wire:browser-wire.webTransport",
        "wire:tunnel.path",
        `access:${ROUTE}.floor`,
        `access:${ROUTE}.guest`,
    ]);
    expect(accessChanges(serializeLock(base), serializeLock(moved))).toEqual([`${ROUTE}: floor "maintainer" → "viewer", guest false → true`]);
});
