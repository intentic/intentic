import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import type { Services } from "../../../composition.js";
import { ensureFreshToken, fileClaudeStore } from "./claude-credentials.js";
import { memoryProviderRefusalStore } from "../../../usage/provider-refusals.js";
import { fileClaudeSeatStore, offerSeatsAgain } from "./claude-seats.js";
import { memorySeats } from "./claude-seats.testing.js";

// Seat store for an account an org switched off; the one property that matters is that nothing else may write it.

const silent = pino({ level: "silent" });

const seatsIn = (dir: string) => fileClaudeSeatStore(join(dir, "seats.json"), silent);

const storeDir = (): string => mkdtempSync(join(tmpdir(), "claude-seats-"));

const REFUSAL = "Your organization has disabled Claude subscription access for Claude Code";

test("a refused seat is remembered, and clearing it puts the account back", async () => {
    const seats = seatsIn(storeDir());
    expect(await seats.read()).toEqual({});

    await seats.refuse("a", REFUSAL);
    expect((await seats.read())["a"]?.reason).toBe(REFUSAL);

    // Cleared by the turn that answers on the account, so an admin re-enabling the seat needs no reconnect.
    await seats.clear("a");
    expect(await seats.read()).toEqual({});
});

// Every turn on a benched account calls refuse again; the first call dates the outage, and a later one restating it
// must not reset the clock.
test("a second refusal keeps the timestamp the first one earned", async () => {
    const seats = seatsIn(storeDir());
    await seats.refuse("a", REFUSAL);
    const first = (await seats.read())["a"];
    await seats.refuse("a", "something else");
    expect((await seats.read())["a"]).toEqual(first);
});

// The account record is a credential rewritten whole on every rotation, sometimes by another daemon that has never
// heard of a seat mark; that's why the mark can't live there. Rotating must not erase it.
test("a token rotation cannot erase a refused seat", async () => {
    const dir = storeDir();
    const [accounts, seats] = [fileClaudeStore(dir, silent), seatsIn(dir)];
    await accounts.write({ id: "a", label: "Work", connectedAt: 1, accessToken: "stale", refreshToken: "r", expiresAt: Date.now() - 1000 });
    await seats.refuse("a", REFUSAL);

    expect(await ensureFreshToken(accounts, "a", async () => ({ accessToken: "fresh" }))).toBe("fresh");
    expect((await seats.read())["a"]?.reason).toBe(REFUSAL);
});

test("the seats file is not mistaken for an account", async () => {
    const dir = storeDir();
    const [accounts, seats] = [fileClaudeStore(dir, silent), seatsIn(dir)];
    await accounts.write({ id: "acct-1", label: "Personal", connectedAt: 1, accessToken: "t" });
    await seats.refuse("acct-1", REFUSAL);
    expect(await accounts.list()).toEqual([{ id: "acct-1", label: "Personal", connectedAt: 1 }]);
});

test("an unreadable seats file reads as no refusals rather than failing the turn behind it", async () => {
    const dir = storeDir();
    await writeFile(join(dir, "seats.json"), `{"a":{"at":`);
    expect(await seatsIn(dir).read()).toEqual({});
    // And it is repaired by the next write rather than staying broken.
    await seatsIn(dir).refuse("a", REFUSAL);
    expect(JSON.parse(await readFile(join(dir, "seats.json"), "utf8"))).toMatchObject({ a: { reason: REFUSAL } });
});

// 2026-12-26: a one-token request asked, every 5 to 30 minutes, whether a switched-off account was back. The person's own
// press to measure again does it now, for nothing: what refused the account is let go, and its next turn finds out.
describe("a press to measure again", () => {
    const PRESSED = Date.now();
    const off = (over: Partial<ProviderRefusal> = {}): ProviderRefusal => ({ at: PRESSED - 60_000, kind: "entitlement", message: REFUSAL, ...over });
    const pressed = async (marks: readonly string[], reads: Record<string, number>, onFile: readonly ProviderRefusal[] = []) => {
        const seats = memorySeats(Object.fromEntries(marks.map((id) => [id, { at: 1, reason: REFUSAL }])));
        const providerRefusals = memoryProviderRefusalStore({ claude: onFile });
        await offerSeatsAgain(
            {
                claudeSeats: seats,
                providerRefusals,
                claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => ["a", "b"].map((id): OauthAccount => ({ id, label: id, connectedAt: 0 })) }),
                accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", {
                    read: async () => Object.fromEntries(Object.entries(reads).map(([id, measuredAt]) => [id, { measuredAt, groups: [] }])),
                }),
                logger: silent,
            },
            PRESSED,
        );
        return { marked: Object.keys(await seats.read()), onFile: ((await providerRefusals.onFile())["claude"] ?? []).map((refusal) => [refusal.kind, refusal.account]) };
    };

    test("lifts what switched an account off, its mark and the refusal on file, and no spent allowance", async () => {
        const spent = off({ kind: "limit", account: "a", resetsAt: Math.floor(PRESSED / 1000) + 3_600 });
        expect(await pressed(["a"], { a: PRESSED + 1 }, [off({ account: "a" }), spent])).toEqual({ marked: [], onFile: [["limit", "a"]] });
        expect(await pressed([], { a: PRESSED + 1 }, [off({ account: "a" })])).toEqual({ marked: [], onFile: [] });
    });

    // A read refused, parked or timed out leaves the old reading: often it was refused in the organisation's own words.
    test("leaves an account its read did not land for, and every other one", async () => {
        expect(await pressed(["a", "b"], { a: PRESSED - 1, b: PRESSED + 1 }, [off({ account: "a" })])).toEqual({ marked: ["a"], onFile: [["entitlement", "a"]] });
        expect(await pressed(["a"], {})).toEqual({ marked: ["a"], onFile: [] });
    });

    test("never fails the press where the marks cannot be read", async () => {
        const broken = unstubbed<Services["claudeSeats"]>("claudeSeats", {
            read: async () => {
                throw new Error("unreadable");
            },
        });
        const press = offerSeatsAgain(
            {
                claudeSeats: broken,
                providerRefusals: memoryProviderRefusalStore({}),
                claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", { list: async () => [] }),
                accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({}) }),
                logger: silent,
            },
            PRESSED,
        );
        expect(await press).toBeUndefined();
    });
});
