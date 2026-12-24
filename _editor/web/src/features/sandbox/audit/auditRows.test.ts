// How audit records become rows: a burst of the same record as one, under the reader's own day, and the export period
// covering both of the days a person picked.
import type { AuditRecord } from "@intentic/sandbox-contract/schemas/audit";
import { byDay, entryActor, exportSpan, presetDays, toEntries } from "./auditRows";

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
