import type { AccountState } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { type AccountReading, modelSources, sourcesNeedingSomeone } from "./modelSources";

// The overview at the top of Sandbox ▸ Models: one row per thing this sandbox can run a model on, and what needs a
// person first. It replaced eight chips that each showed one provider, so "is any of it broken" took eight presses.

const when = (epochSeconds: number): string => `at ${epochSeconds}`;
const ready: AccountState = { kind: `ready`, room: 80 };
const account = (label: string, state: AccountState = ready): AccountReading => ({ label, state });

it(`puts what a person can fix first, saying which account and what to do`, () => {
    const sources = modelSources(
        [
            { kind: `account`, provider: `codex`, label: `ChatGPT`, accounts: [account(`fine@example.com`)] },
            {
                kind: `account`,
                provider: `claude`,
                label: `Claude`,
                accounts: [account(`work`), account(`home`, { kind: `blocked`, fix: `reconnect`, reason: `Signed out` })],
            },
        ],
        when,
    );

    expect(sources[0]).toMatchObject({ provider: `claude`, standing: `attention`, line: `home: sign in again` });
    expect(sourcesNeedingSomeone(sources)).toBe(1);
});

// A seat only an organisation's admin can hand back is not the reader's to fix, and is told apart by its tone; with
// another account serving, the provider still runs and nothing is owed.
it(`tells a seat only an admin can restore from one the reader can fix`, () => {
    const lost = account(`team`, { kind: `blocked`, fix: `admin`, reason: `Seat removed` });
    const [alone] = modelSources([{ kind: `account`, provider: `claude`, label: `Claude`, accounts: [lost] }], when);
    expect(alone).toMatchObject({ standing: `blocked`, line: `team: an organisation admin has to restore the seat` });

    const [covered] = modelSources([{ kind: `account`, provider: `claude`, label: `Claude`, accounts: [lost, account(`mine`)] }], when);
    expect(covered?.standing).toBe(`ready`);
});

it(`says when a provider whose every account is resting serves again, and sorts it after the ones that serve`, () => {
    const sources = modelSources(
        [
            {
                kind: `account`,
                provider: `claude`,
                label: `Claude`,
                accounts: [
                    account(`one`, { kind: `spent`, reopensAt: 2000 }),
                    account(`two`, { kind: `blocked`, fix: `wait`, reason: `Busy`, until: 1500 }),
                ],
            },
            { kind: `local`, provider: `endpoint:qwen`, label: `Qwen3 30B` },
        ],
        when,
    );

    expect(sources.map((source) => source.provider)).toEqual([`endpoint:qwen`, `claude`]);
    expect(sources[1]).toMatchObject({ standing: `waiting`, line: `Resting until at 1500` });
    expect(sourcesNeedingSomeone(sources)).toBe(0);
});
