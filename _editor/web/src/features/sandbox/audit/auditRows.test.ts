// How audit records become rows: a burst of the same record as one, under the reader's own day, and the export period
// covering both of the days a person picked.
import { AUDIT_ACTIONS, type AuditRecord } from "@intentic/sandbox-contract/schemas/audit";
import { actionTitle, actorShort, byDay, conversationOf, entryActor, exportSpan, presetDays, runOf, toEntries } from "./auditRows";

const auditRecord = (at: number, fields: Partial<AuditRecord> = {}): AuditRecord => ({
    v: 1,
    id: `r${at}`,
    at,
    actor: { kind: `system`, reason: `sandbox credential` },
    action: `capability.add`,
    prevHash: ``,
    hash: `h${at}`,
    ...fields,
});

test(`a press written twice in a moment is one row, named by the person rather than the sandbox's credential`, () => {
    const owner = { kind: `member`, email: `owner@example.com`, role: `owner` } as const;
    const entries = toEntries([
        auditRecord(5000, { action: `conversation.break_policy`, target: `c-1` }),
        auditRecord(4990, { action: `conversation.break_policy`, target: `c-1`, actor: owner }),
        auditRecord(4000, { action: `conversation.break_policy`, target: `c-2`, actor: owner }),
        auditRecord(3000, { action: `settings.change`, details: { changed: [{ key: `a` }] } }),
        auditRecord(2900, { action: `settings.change`, details: { changed: [{ key: `b` }] } }),
        auditRecord(2000, { outcome: `refused` }),
        auditRecord(1000),
    ]);
    expect(entries.map((entry) => entry.records.length)).toEqual([2, 1, 1, 1, 1, 1]);
    expect(entryActor(entries[0]!)).toEqual({ actor: owner, others: 1 });
    // The same action minutes apart is done twice, not echoed.
    expect(toEntries([auditRecord(10 * 60_000), auditRecord(1000)])).toHaveLength(2);
});

test(`rows fall under the reader's own day, today and yesterday by name`, () => {
    const now = new Date(2026, 9, 15, 12).getTime();
    const days = byDay(toEntries([auditRecord(new Date(2026, 9, 15, 9).getTime()), auditRecord(new Date(2026, 9, 15, 1).getTime(), { action: `auth.sign_in` }), auditRecord(new Date(2026, 9, 14, 23).getTime()), auditRecord(new Date(2026, 9, 12, 8).getTime())]), now);
    expect(days.map((day) => [day.label, day.entries.length])).toEqual([
        [`Today`, 2],
        [`Yesterday`, 1],
        [`Monday, October 12`, 1],
    ]);
});

test(`an export covers both picked days whole, and a backwards period is refused`, () => {
    const span = exportSpan(`2026-10-01`, `2026-10-02`);
    expect(span).toEqual({ from: new Date(2026, 9, 1).getTime(), to: new Date(2026, 9, 3).getTime() });
    expect(exportSpan(`2026-10-02`, `2026-10-01`)).toBeUndefined();
    expect(exportSpan(``, `2026-10-01`)).toBeUndefined();
});

test(`each one-press period names the two days it covers`, () => {
    const today = new Date(2026, 0, 15);
    expect(presetDays(`thisMonth`, today)).toEqual({ from: `2026-01-01`, to: `2026-01-15` });
    expect(presetDays(`lastMonth`, today)).toEqual({ from: `2025-12-01`, to: `2025-12-31` });
    expect(presetDays(`last30`, today)).toEqual({ from: `2025-12-17`, to: `2026-01-15` });
});

test(`every action the daemon writes reads as a sentence, and one it does not know keeps its name`, () => {
    expect(AUDIT_ACTIONS.filter((action) => actionTitle(action).includes(action) || actionTitle(action).includes(`sandboxAudit`))).toEqual([]);
    expect(actionTitle(`wallet.card.used`)).toBe(`Payment card used`);
    expect(actionTitle(`moon.landing`)).toBe(`moon.landing`);
});

test(`a row leads to the conversation whose agent did it, or that it was done to`, () => {
    const lead = (fields: Partial<AuditRecord>): string | undefined => conversationOf(toEntries([auditRecord(1000, fields)])[0]!);
    const agent = { kind: `agent`, conversationId: `c-1` } as const;
    expect(lead({ action: `wallet.payment.paid`, target: `shop.example`, actor: agent })).toBe(`c-1`);
    expect(lead({ action: `conversation.discard`, target: `c-2` })).toBe(`c-2`);
    expect(lead({ action: `seal.make`, target: `c-3` })).toBe(`c-3`);
    // Deleted for good, a house rule, and a setting: nothing to open.
    expect([lead({ action: `conversation.purge`, target: `c-4` }), lead({ action: `seal.house.set`, target: `own` }), lead({ action: `secret.set`, target: `TOKEN` })]).toEqual([undefined, undefined, undefined]);
    expect(actorShort(agent, () => `Renew the domain`)).toBe(`Renew the domain`);
    expect(actorShort(agent, () => undefined)).toBe(`Agent c-1`);
});

test(`an address names one run by its conversation and start, still open-ended while it runs`, () => {
    expect(runOf({ agent: `c-1`, from: `1000`, to: `2000` })).toEqual({ conversation: `c-1`, from: 1000, to: 2000 });
    expect(runOf({ agent: `c-1`, from: `1000` })).toEqual({ conversation: `c-1`, from: 1000 });
    expect([runOf({ from: `1000` }), runOf({ agent: `c-1` }), runOf({ agent: `c-1`, from: `soon` })]).toEqual([undefined, undefined, undefined]);
});
