import { unstubbed } from "@intentic/testing";
import type { AccountUsage, ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { pino } from "pino";
import type { Services } from "../../../../composition.js";
import { HELD_AT_THE_DOOR, handPicked, sandboxStarted, spentDoor } from "../holds/spent-door.js";
import { claudeLimitRefusal, claudeReading } from "../../../providers/claude/claude-usage.testing.js";

/* A rebuild's restart re-ran three Codex subagents onto an allowance every account read as spent, and two of them sat on
   the translator's Retry-After as working (2026-10-13). What the sandbox starts by itself is held at the door instead;
   what a person sends always goes. */

const NOW = Date.now();
const IN_AN_HOUR = Math.floor(NOW / 1000) + 3_600;

// A Claude account's five-hour pool, as the reader files it (rounded).
const fiveHour = (utilization: number, resetsAt?: number): AccountUsage => claudeReading({ five_hour: { utilization, resetsAt } }, NOW);

// One Claude account, read as the account rows read it: its reading, and the refusals on file, which alone prove a
// Claude account spent (its pools are rounded).
const claude = (usage: AccountUsage, refusals: readonly ProviderRefusal[] = []): Services =>
    unstubbed<Services>(`services`, {
        claudeStore: unstubbed<Services[`claudeStore`]>(`claudeStore`, {
            // SAFETY: the verdict reads an account's id alone from the store's rows; the rest is the row's own business.
            list: async () => [{ id: `one` }] as Awaited<ReturnType<Services[`claudeStore`][`list`]>>,
        }),
        claudeSeats: unstubbed<Services[`claudeSeats`]>(`claudeSeats`, { read: async () => ({}) }),
        accountUsage: unstubbed<Services[`accountUsage`]>(`accountUsage`, { read: async () => ({ one: usage }) }),
        providerRefusals: unstubbed<Services[`providerRefusals`]>(`providerRefusals`, { onFile: async () => ({ claude: refusals }) }),
        logger: pino({ level: `silent` }),
    });

const turn = { conversationId: `child-1`, agent: `claude`, model: `claude-opus-5-5` };
// The refusal that proves the one account spent: until an hour from now, or with no instant named.
const refusedUntil = (resetsAt?: number): readonly ProviderRefusal[] => [claudeLimitRefusal({ account: `one`, resetsAt, at: NOW - 60_000 })];

describe(`which turns the sandbox started by itself`, () => {
    it(`counts a restart's re-run, whoever first said its words`, () => {
        expect(sandboxStarted({ resume: `restart`, speaker: { kind: `person`, email: `ada@example.com` } })).toBe(true);
    });

    it(`counts words no person typed: a parent's, a watch's, an unattributed one`, () => {
        expect(sandboxStarted({ speaker: { kind: `agent`, conversationId: `parent` } })).toBe(true);
        expect(sandboxStarted({ speaker: { kind: `sandbox`, source: `watch` } })).toBe(true);
        expect(sandboxStarted({})).toBe(true);
    });

    it(`never counts a person's own message, or any press on a held turn`, () => {
        expect(sandboxStarted({ speaker: { kind: `person`, email: `ada@example.com` } })).toBe(false);
        expect(sandboxStarted({ resume: `limit`, speaker: { kind: `agent`, conversationId: `parent` } })).toBe(false);
        expect(sandboxStarted({ resume: `continued` })).toBe(false);
    });
});

describe(`the door a sandbox-started turn passes`, () => {
    it(`holds it on an allowance every account has spent, until the reopening the records name`, async () => {
        const held = await spentDoor(claude(fiveHour(100, IN_AN_HOUR), refusedUntil(IN_AN_HOUR)), { ...turn, speaker: { kind: `agent`, conversationId: `parent` } }, NOW);

        expect(held).toMatchObject({ kind: `error`, code: `rate_limit`, resetsAt: IN_AN_HOUR });
        expect(held?.message).toContain(HELD_AT_THE_DOOR);
    });

    it(`lets a person's own message through whatever the records say`, async () => {
        await expect(spentDoor(claude(fiveHour(100, IN_AN_HOUR), refusedUntil(IN_AN_HOUR)), { ...turn, speaker: { kind: `person`, email: `ada@example.com` } }, NOW)).resolves.toBeUndefined();
    });

    it(`lets it through while any room is left`, async () => {
        await expect(spentDoor(claude(fiveHour(96, IN_AN_HOUR)), { ...turn, resume: `restart` }, NOW)).resolves.toBeUndefined();
    });

    // agent.pick, 2026-12-23: the person chose the account for whatever turn came next, so the provider answers for it.
    it(`lets a wake through on the account a person picked for the next turn, and on no other hand pick it carries`, async () => {
        const wake = { ...turn, account: `one`, accountPicked: true, speaker: { kind: `sandbox`, source: `watch` } } as const;
        const services = claude(fiveHour(100, IN_AN_HOUR), refusedUntil(IN_AN_HOUR));
        await expect(spentDoor(services, { ...wake, pick: { at: 1, account: true } }, NOW)).resolves.toBeUndefined();
        expect(handPicked({ ...wake, pick: { at: 1, account: true } })).toBe(true);
        // A pick from an earlier press, or a standing one that named no account, is nobody's word on this account.
        for (const carried of [wake, { ...wake, pick: { at: 1 } }]) {
            await expect(spentDoor(services, carried, NOW)).resolves.toMatchObject({ code: `rate_limit` });
            expect(handPicked(carried)).toBe(false);
        }
    });

    // Held with no reopening, it would wait on a press nothing tells anyone to make; the provider's own refusal says more.
    it(`lets it through when the spent allowance names no reopening`, async () => {
        await expect(spentDoor(claude(fiveHour(100), refusedUntil()), { ...turn, resume: `restart` }, NOW)).resolves.toBeUndefined();
    });
});
