import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { PORT_SLOT_COUNT, portSlotsFromToken, sandboxIdFromToken } from "./tunnel-ids.js";

// The digests every language spells again (ic's util.blood, sandbox-run's Web Crypto twin) are held to the
// run contract's names.fixture.json, which each of them is tested against. SAFETY: the fixture is this repository's own
// file; the assertions below fail on any field it lacks.
const SHARED = JSON.parse(readFileSync(join(repoRoot(import.meta.url), "_shared/sandbox-run/src/names.fixture.json"), "utf8")) as {
    readonly sandboxIds: { readonly vectors: { readonly token: string; readonly id: string }[] };
};

test("no token is no id, and port slots are distinct DNS-safe labels only the token gives", () => {
    expect(sandboxIdFromToken("")).toBeUndefined();
    const slots = portSlotsFromToken("connect-token-one");
    expect(new Set(slots).size).toBe(PORT_SLOT_COUNT);
    expect(slots.filter((slot) => !/^[0-9a-f]{12}$/.test(slot))).toEqual([]);
    expect(slots).not.toContain(sandboxIdFromToken("connect-token-one"));
    expect(portSlotsFromToken("connect-token-two")).not.toEqual(slots);
});

test.each(SHARED.sandboxIds.vectors)("the sandbox id of $token is $id, the digest ic and the browser derive too", ({ token, id }) => {
    expect(sandboxIdFromToken(token)).toBe(id);
});
