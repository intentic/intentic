import type { IntenticApi } from "@intentic/extension-api";
import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { switchedOffBadge } from "./attention";
import { bindHost } from "./host";

const failed = { at: 1, outcome: `error` as const };
const automation = (id: string, extra: Partial<AutomationSummary> = {}): AutomationSummary => ({
    id,
    trigger: { kind: `schedule`, cron: `0 3 * * *` },
    prompt: `Do the thing.`,
    enabled: true,
    runs: [failed],
    ...extra,
});
const as = (role: string): void => bindHost({ sandbox: { role: () => role } } as unknown as IntenticApi);

const jobs = [
    automation(`still-trying`),
    automation(`off-by-hand`, { enabled: false }),
    automation(`off-by-sandbox`, { enabled: false, quarantined: { at: 2, failures: 3 } }),
    automation(`back-on`, { quarantined: { at: 2, failures: 3 } }),
];

it(`counts only what the sandbox switched off itself, and nothing where there is none`, () => {
    as(`owner`);
    expect(switchedOffBadge(jobs)).toMatchObject({ count: 1, tone: `danger` });
    expect(switchedOffBadge(jobs.filter(({ id }) => id !== `off-by-sandbox`))).toBeUndefined();
});

it(`counts nothing for a reader who may not switch it back on`, () => {
    as(`viewer`);
    expect(switchedOffBadge(jobs)).toBeUndefined();
});
