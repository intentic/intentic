import type { AgentJob } from "@intentic/sandbox-contract/schemas/agents";
import { jobPhase, runningJobs } from "../jobPhase";

const job = (over: Partial<AgentJob> = {}): AgentJob => ({ id: `job-1`, label: `Build`, session: `s`, startedAt: 1_000, ...over });
const running = { kind: `running`, startedAt: 1_000, session: `s` } as const;
const took = [1_000, 5_000] as const;

it.each<[string, AgentJob | undefined, ReturnType<typeof jobPhase>]>([
    [`still running`, job(), running],
    [`left running for the person`, job({ handed: true, ports: [5173] }), { ...running, handed: true, ports: [5173] }],
    [`being stopped`, job({ stoppedBy: `person` }), { ...running, stopping: `person` }],
    [`over cleanly`, job({ endedAt: 5_000, exitCode: 0 }), { kind: `finished`, took }],
    [`failed`, job({ endedAt: 5_000, exitCode: 2 }), { kind: `failed`, exitCode: 2, took }],
    [`gone without a code`, job({ endedAt: 5_000 }), { kind: `ended`, took }],
    // Its exit code is the signal's, never a failure of its own.
    [`stopped`, job({ endedAt: 5_000, exitCode: 143, stoppedBy: `turn` }), { kind: `stopped`, by: `turn`, took }],
    [`no longer on the card`, undefined, { kind: `untracked` }],
])(`reads a job %s`, (_what, live, phase) => {
    expect(jobPhase(live)).toEqual(phase);
});

it(`counts only the jobs still running, oldest first`, () => {
    const jobs = [job({ id: `late`, startedAt: 3_000 }), job({ id: `done`, endedAt: 900 }), job({ id: `early` })];
    expect(runningJobs(jobs).map((entry) => entry.id)).toEqual([`early`, `late`]);
});
