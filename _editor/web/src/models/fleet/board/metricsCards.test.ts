import "@intentic/testing/dom";
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { childAgent, fleetAgent } from "../../../testing/fleetAgent";
import { runCardKey } from "../../sandbox/liveMetrics";
import { laneGroups } from "../useAgents-fleet";
import { cardMetricsOf } from "./metricsCards";

// Each conversation's processes count on the card the board draws it under.
const run = { runId: `r1`, workflow: { id: `wf`, name: `Nightly review` }, steps: [{ conversationId: `s1`, state: `done` }, { conversationId: `s2`, state: `running` }] } as unknown as WorkflowRun;
const metrics = (sessions: SandboxMetrics[`sessions`], fleet: Parameters<typeof laneGroups>[0]) =>
    cardMetricsOf({ sessions } as SandboxMetrics, laneGroups(fleet), [run]);

it(`sums a family on the card it rides under, a run's steps on the run's, resident and swap together`, () => {
    const { usage, runs } = metrics(
        {
            p: { processes: 2, rssBytes: 300, cpuPercent: 1.2 },
            c: { processes: 5, rssBytes: 800, swapBytes: 100, cpuPercent: 80 },
            g: { processes: 1, rssBytes: 100 },
            s2: { processes: 3, rssBytes: 200 },
        },
        [fleetAgent(`p`), childAgent(`c`, `p`), childAgent(`g`, `c`)],
    );
    expect([...usage.keys()].toSorted()).toEqual([`p`, runCardKey(`r1`)]);
    expect(usage.get(`p`)).toMatchObject({ memoryBytes: 1300, cpuPercent: 81.2, processes: 8, own: { memoryBytes: 300, processes: 2 }, subagents: 2 });
    expect(usage.get(runCardKey(`r1`))).toMatchObject({ memoryBytes: 200, cpuPercent: undefined, subagents: 0 });
    // A press on the run's row opens its running step.
    expect(runs.get(runCardKey(`r1`))).toEqual({ title: `Nightly review`, opens: `s2` });
});

it(`counts a child standing as its own card there and on its spawner's, and a run's steps on the agent that ran it`, () => {
    const { usage } = metrics({ p: { processes: 1, rssBytes: 100 }, words: { processes: 4, rssBytes: 2000 }, s2: { processes: 1, rssBytes: 10 } }, [
        fleetAgent(`p`),
        childAgent(`words`, `p`, { unsent: true }),
        childAgent(`s2`, `p`),
    ]);
    expect(usage.get(`words`)).toMatchObject({ memoryBytes: 2000, subagents: 0, parent: `p` });
    expect(usage.get(runCardKey(`r1`))).toMatchObject({ memoryBytes: 10, parent: `p` });
    expect(usage.get(`p`)).toMatchObject({ memoryBytes: 2110, own: { memoryBytes: 100 } });
});
