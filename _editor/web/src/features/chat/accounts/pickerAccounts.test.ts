import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { readingHeadroom } from "@intentic/sandbox-contract/models/plan-pools";
import { capacityCounts, matchAccounts, pickerOrder, sameModelOn } from "./pickerAccounts";
import { providerDefaultModel, providerModels } from "../../../models/providers/providerCatalog";
import type { PlanHeadroom } from "../../../models/providers/usage/usageStatus";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// The two derivations behind a folded account list: the summary line a fold states in place of its
// rows, and the filter that finds one row inside it. Both pure functions.

// pickerAccounts reaches useChat for live account lists; stub its side-effecting seams so import
// stays inert.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc() }));
jest.doMock("../../../models/conversations/accounts/useChat-accounts", () => ({
    accountsOf: jest.fn(() => []),
    refreshConnections: jest.fn(async () => {}),
    subscriptionOnly: jest.fn(() => false),
}));

const headroom = (percent: number): PlanHeadroom => ({
    percent,
    tone: `text-link`,
    stale: false,
    measuredAt: 0,
    unread: undefined,
    pools: [],
    binding: undefined,
    uncovered: [],
    contradicted: undefined,
});

// A row as the picker builds it: its ring, and the verdict the contract's rule gives that reading.
const row = (label: string, percent?: number, subtitle?: string, state?: AccountState) => ({
    label,
    subtitle,
    headroom: percent === undefined ? undefined : headroom(percent),
    state:
        state ??
        readingHeadroom(
            percent === undefined
                ? undefined
                : { measuredAt: 0, groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: percent, gates: `all` }] }] },
        ),
});

test("bands a pool by account count, worst first: the one figure that survives folding", () => {
    // Banded off each row's verdict, so this summary and the Usage tab's bar agree on the same account: spent is the
    // contract's line (100), tight a tint from 75.
    const counts = capacityCounts(`claude`, [row(`a`, 12), row(`b`, 80), row(`c`, 100), row(`d`, 40), row(`e`, 95)]);
    expect(counts.map((count) => [count.band, count.count])).toEqual([
        [`spent`, 1],
        [`tight`, 2],
        [`room`, 2],
    ]);
    // A seat nothing can run on is not a degree of fullness, whatever its ring says.
    const blocked = capacityCounts(`claude`, [row(`a`, 3, undefined, { kind: `blocked`, fix: `admin`, reason: `No seat.` })]);
    expect(blocked.map((count) => [count.band, count.count])).toEqual([[`blocked`, 1]]);
});

test("counts a never-measured account as unread rather than as room: unknown is not headroom", () => {
    const counts = capacityCounts(`claude`, [row(`a`, 5), row(`b`)]);
    expect(counts.find((count) => count.band === `unread`)?.count).toBe(1);
    expect(counts.find((count) => count.band === `room`)?.count).toBe(1);
});

test("says nothing at all for a plan that publishes no limits, rather than reporting it as a degree of fullness", () => {
    // SuperGrok publishes no pools; every row bands as `none` and the capacity line drops it entirely.
    expect(capacityCounts(`grok`, [row(`a`), row(`b`)])).toEqual([]);
});

test("matches the identity line as well as the name: a pool is looked up by the part of the address you remember", () => {
    const rows = [row(`Google`, 10, `radarsuspam12@gmail.com`), row(`Google`, 10, `radratdev@gmail.com`)];
    expect(matchAccounts(rows, `spam12`)).toEqual([rows[0]!]);
    expect(matchAccounts(rows, `RADRATDEV`)).toEqual([rows[1]!]);
});

test("an empty or blank query is not a filter: the whole list comes back", () => {
    const rows = [row(`a`, 10), row(`b`, 10)];
    expect(matchAccounts(rows, ``)).toBe(rows);
    expect(matchAccounts(rows, `   `)).toBe(rows);
});

test("draws what can take a turn first, then what waits on a clock, then what a person must fix, keeping the provider's order in each", () => {
    // Tiers, not a sort by room: rows must not trade places as readings stream in under the pointer.
    const bench: AccountState = { kind: `blocked`, fix: `wait`, reason: `Cooling down.`, until: 1 };
    const seatless: AccountState = { kind: `blocked`, fix: `admin`, reason: `No seat.` };
    const listed = [
        row(`seatless`, undefined, undefined, seatless),
        row(`spent`, 100),
        row(`room`, 12),
        row(`bench`, undefined, undefined, bench),
        row(`tight`, 90),
        row(`unread`),
    ];
    expect(pickerOrder(`claude`, listed).map((entry) => entry.label)).toEqual([`room`, `tight`, `unread`, `spent`, `bench`, `seatless`]);
});

// An account whose plan does not include the model runs other models: it is neither broken nor waiting, so it goes last,
// and a folded list counts it apart, never as a fullness of the model's.
test("sets the accounts whose plan lacks the model apart: last in the list, and counted on their own", () => {
    const offPlan: AccountState = { kind: `blocked`, fix: `plan`, reason: `GPT-6.2-Sol is not on this account's plan` };
    const seatless: AccountState = { kind: `blocked`, fix: `admin`, reason: `No seat.` };
    const listed = [row(`free`, undefined, undefined, offPlan), row(`seatless`, undefined, undefined, seatless), row(`team`, 100)];
    expect(pickerOrder(`codex`, listed).map((entry) => entry.label)).toEqual([`team`, `seatless`, `free`]);
    expect(capacityCounts(`codex`, listed).map((count) => [count.band, count.count, count.label])).toEqual([
        [`blocked`, 1, `can't serve`],
        [`spent`, 1, `spent`],
        [`offPlan`, 1, `not on plan`],
    ]);
});

// A switch between a sign-in and its vendor's key keeps the model: the same id where both list it, else the same model
// under the other's id (a key lists dated API ids), else its family's newest there, else that one's default.
test("a credential switch lands on the same model under the id the other one lists", () => {
    const KEY = `endpoint/anthropic`;
    providerModels.value = {
        ...providerModels.value,
        [KEY]: [
            { value: `claude-opus-5-20260201`, label: `Claude Opus 5` },
            { value: `claude-opus-4-5-20251101`, label: `Claude Opus 4.5` },
            { value: `claude-haiku-4-5-20251001`, label: `Claude Haiku 4.5` },
        ],
    };
    providerDefaultModel.value = { ...providerDefaultModel.value, [KEY]: `claude-haiku-4-5-20251001` };

    expect(sameModelOn(KEY, `claude-haiku-4-5-20251001`)).toBe(`claude-haiku-4-5-20251001`);
    expect(sameModelOn(KEY, `claude-opus-5`)).toBe(`claude-opus-5-20260201`);
    expect(sameModelOn(KEY, `claude-opus-4-5`)).toBe(`claude-opus-4-5-20251101`);
    // A version the key does not list is its family's newest there, and a family it lacks its default.
    expect(sameModelOn(KEY, `claude-opus-6`)).toBe(`claude-opus-5-20260201`);
    expect(sameModelOn(KEY, `claude-sonnet-5`)).toBe(`claude-haiku-4-5-20251001`);
});
