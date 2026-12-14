// jsdom: mounts the line a job's panel shows and reads what it says.
import "@intentic/testing/dom";
import type { UsageRollupRow } from "@intentic/sandbox-contract/schemas/providers/usage";
import { type App, createApp, h, nextTick, ref } from "vue";
import { shiftDay, todayUtc } from "../../usage/usageChart";
import JobWeekSpend from "./JobWeekSpend.vue";
import { JOB_SPEND_ROWS } from "./jobState";

// Pins what a job's week says: its turns and cost over the last seven UTC days, whichever extension spent it, marked a
// floor once a turn went unpriced, and nothing at all for a job that ran none in that week.

// The ledger's rows, handed through the seam the page's ancestors would leave to useUsage.
const rows = ref<readonly UsageRollupRow[]>([]);

const row = (over: Partial<UsageRollupRow>): UsageRollupRow => ({
    day: todayUtc(),
    provider: `claude`,
    harness: `native`,
    turns: 1,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 1,
    durationMs: 0,
    ...over,
});

let app: App | undefined;
const mount = async (role: string): Promise<string> => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(JobWeekSpend, { role }) });
    app.provide(JOB_SPEND_ROWS, () => ({ rows }));
    app.mount(host);
    await nextTick();
    return host.textContent?.trim() ?? ``;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    rows.value = [];
});

it(`says the week's turns and cost of that job alone, an extension's spend of it included`, async () => {
    rows.value = [
        row({ job: `pipeline-fix`, extension: `intentic.pipelines`, turns: 9, costUsd: 2.5 }),
        row({ job: `pipeline-fix`, turns: 5, costUsd: 0.7, day: shiftDay(todayUtc(), -6) }),
        // Older than the week, and another job's: neither counts.
        row({ job: `pipeline-fix`, turns: 100, costUsd: 50, day: shiftDay(todayUtc(), -7) }),
        row({ job: `commit-message`, turns: 40, costUsd: 1 }),
    ];
    expect(await mount(`pipeline-fix`)).toBe(`This week: 14 turns · $3.20`);
});

it(`marks the cost a floor when a turn in it went unpriced`, async () => {
    rows.value = [row({ job: `loop-iteration`, turns: 1, costUsd: 0.4 }), row({ job: `loop-iteration`, turns: 1, costUsd: 0, costKnown: false })];
    expect(await mount(`loop-iteration`)).toBe(`This week: 2 turns · ≥ $0.40`);
});

it(`says nothing for a job that ran none this week`, async () => {
    rows.value = [row({ job: `commit-message` }), row({ costUsd: 4 })];
    expect(await mount(`session-title`)).toBe(``);
});
