import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { capacityCounts, matchAccounts, pickerOrder, sameModelOn } from "./pickerAccounts";
import { providerDefaultModel, providerModels } from "../../../models/providers/providerCatalog";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// The derivations behind the account list: its order, the counts a fold states in place of its rows, the filter that
// finds one row, and the model a credential switch lands on.

// pickerAccounts reaches useChat for live account lists; stub its side-effecting seams so import stays inert.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({ sandboxRpc: fakeSandboxRpc() }));
jest.doMock("../../../models/conversations/accounts/useChat-accounts", () => ({
    accountsOf: jest.fn(() => []),
    refreshConnections: jest.fn(async () => {}),
    subscriptionOnly: jest.fn(() => false),
}));

const row = (label: string, state: AccountState) => ({ label, state });
const ready = (room: number): AccountState => ({ kind: `ready`, room });
const blocked = (fix: `admin` | `plan` | `wait`): AccountState => ({ kind: `blocked`, fix, reason: `Why.` });

// Tiers, not a sort by room: rows must not trade places as readings stream in under the pointer. An account whose plan
// does not include the model is neither broken nor waiting, so it goes last and is counted apart.
test("draws what can take a turn first, then what waits on a clock, what a person must fix, and what its plan rules out", () => {
    const listed = [
        row(`offPlan`, blocked(`plan`)),
        row(`seatless`, blocked(`admin`)),
        row(`spent`, { kind: `spent` }),
        row(`tight`, ready(10)),
        row(`room`, ready(88)),
        row(`unread`, { kind: `unknown` }),
    ];
    expect(pickerOrder(`claude`, listed).map((entry) => entry.label)).toEqual([`tight`, `room`, `unread`, `spent`, `seatless`, `offPlan`]);
    expect(Object.fromEntries(capacityCounts(`claude`, listed).map(({ band, count }) => [band, count]))).toEqual({
        blocked: 1,
        spent: 1,
        tight: 1,
        room: 1,
        unread: 1,
        offPlan: 1,
    });
    // Cursor publishes no pools, which is no degree of fullness.
    expect(capacityCounts(`cursor`, [row(`a`, { kind: `unknown` })])).toEqual([]);
});

test("finds a row by any part of what it shows, and leaves the list whole for a blank query", () => {
    const rows = [
        { label: `Google`, subtitle: `radarsuspam12@gmail.com` },
        { label: `Google`, subtitle: `radratdev@gmail.com` },
    ];
    expect(matchAccounts(rows, `RADRATDEV`)).toEqual([rows[1]!]);
    expect(matchAccounts(rows, `   `)).toBe(rows);
});

// The same id where both list it, else the same model under the other's id (a key lists dated API ids), else its
// family's newest there, else that one's default.
test("a credential switch lands on the same model under the id the other one lists", () => {
    const KEY = `endpoint/anthropic`;
    const HAIKU = `claude-haiku-4-5-20251001`;
    providerModels.value = {
        ...providerModels.value,
        [KEY]: [`claude-opus-5-20260201`, `claude-opus-4-5-20251101`, HAIKU].map((value) => ({ value, label: value })),
    };
    providerDefaultModel.value = { ...providerDefaultModel.value, [KEY]: HAIKU };

    expect([HAIKU, `claude-opus-5`, `claude-opus-4-5`, `claude-opus-6`, `claude-sonnet-5`].map((model) => sameModelOn(KEY, model))).toEqual([
        HAIKU,
        `claude-opus-5-20260201`,
        `claude-opus-4-5-20251101`,
        `claude-opus-5-20260201`,
        HAIKU,
    ]);
});
