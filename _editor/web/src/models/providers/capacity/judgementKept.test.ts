import { accountFacts, accountState, modelCapacity } from "../usage/usageStatus";
import { providerAccounts, providerRefusals, setAccountUsage } from "../providerAccounts";
import { judgementOf } from "./providerJudgement";

// Pins that a provider is judged once for every account and model asked about, and that a judgement is never kept past
// what changes it: a reading, a refusal, or the clock reaching an instant one of them names.

const NOW = 1_800_000_000_000;
const RESET = NOW / 1000 + 600;
const usage = (utilization: number) => ({
    measuredAt: NOW - 1000,
    groups: [
        {
            id: `plan`,
            gates: `all` as const,
            windows: [{ id: `plan:5h`, kind: `five_hour`, utilization, resetsAt: RESET, periodSeconds: 18_000, gates: `all` as const }],
        },
    ],
});
const account = (id: string, utilization: number) => ({ id, label: id, connectedAt: 0, usage: usage(utilization) });

const before = { accounts: providerAccounts.value, refusals: providerRefusals.value };
beforeEach(() => {
    providerAccounts.value = { ...before.accounts, claude: [account(`a`, 100), account(`b`, 20)] };
    providerRefusals.value = {};
});
afterAll(() => {
    providerAccounts.value = before.accounts;
    providerRefusals.value = before.refusals;
});

const kindOf = (id: string, now: number) =>
    accountState(`claude`, accountFacts(providerAccounts.value[`claude`]!.find((row) => row.id === id)!), undefined, now).kind;

it(`is one judgement for every account and model asked about while nothing changes`, () => {
    const first = judgementOf(`claude`, NOW);
    expect([kindOf(`a`, NOW + 5), kindOf(`b`, NOW + 5)]).toEqual([`spent`, `ready`]);
    modelCapacity(`claude`, { id: `claude-opus-5-5` }, NOW + 9);
    expect(judgementOf(`claude`, NOW + 60_000)).toBe(first);
    expect(first.statesFor({ id: `m` })).toBe(first.statesFor({ id: `m` }));
});

it(`is reached again at the very instant a window resets`, () => {
    expect(kindOf(`a`, RESET * 1000 - 1)).toBe(`spent`);
    expect(kindOf(`a`, RESET * 1000)).not.toBe(`spent`);
});

it(`is reached again once a reading or a refusal lands`, () => {
    expect(kindOf(`b`, NOW)).toBe(`ready`);
    setAccountUsage(`claude`, `b`, { ...usage(100), measuredAt: NOW });
    expect(kindOf(`b`, NOW)).toBe(`spent`);
    setAccountUsage(`claude`, `b`, { ...usage(20), measuredAt: NOW + 1 });
    expect(kindOf(`b`, NOW + 1)).toBe(`ready`);
    providerRefusals.value = { claude: [{ kind: `auth`, account: `b`, at: NOW + 2, message: `signed out` }] };
    expect(kindOf(`b`, NOW + 2)).toBe(`blocked`);
});
