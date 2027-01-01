import type { ExtensionServerApi } from "@intentic/extension-api";
import { type CiFailure, CiFailureSchema, CiOwnerStepKeptSchema, type CiRepairHandOver } from "@intentic/sandbox-contract/schemas/ci";
import { z } from "zod";
import { opt } from "./opt.js";

/* MAIN'S REPAIR, AS THIS EXTENSION KEEPS IT (2026-11-26), in `repair.json` under its own state directory: each main-line
   branch failing now with its one fix agent's streak (findings, decisions, turns), the newest run of each workflow that
   passed on a main line, the runs re-run for the CI fleet and those it failed again (runner-waits.ts), and the step outside the repository each fix agent ended on.
   Until 2026-11-26 the daemon kept these in its CI store, beside the webhook secret (ci-store.ts there); the first activation takes
   them over (POST /ci/repair/hand-over), so a sandbox's streaks and their turn counts carry across the update. Besides,
   per repository, the newest run whose news this backend took, from which a gap in its event stream is caught up; and
   (2026-12-21) the mark that the `autoRepair` setting was carried onto the repair job (repair-switch.ts). */

// Fleet re-runs kept per repo; a run older than these is long past being heard of again.
const FLEET_RERUNS_KEPT = 50;
const RUNNER_WAITS_KEPT = 50;
// Owner steps kept, newest by when they were said, and as many pushes; a fix agent older than these has scrolled off the
// board.
const OWNER_STEPS_KEPT = 50;
const PUSHES_KEPT = 50;

// A step as the board serves it (the contract's), and (2026-12-09) what only the backend reads of it: the computers it
// waits on that were away when it was said, and whether one of them coming back has set the agent going on it since
// (device-return.ts).
const OwnerStepKeptSchema = CiOwnerStepKeptSchema.extend({
    away: z.array(z.string()).optional(),
    woke: z.object({ device: z.string(), at: z.number() }).optional(),
});

// (2026-12-22) A main-line run the CI runners failed again after its first re-run (runner-waits.ts): the later re-runs
// booked so far, when the next is due, or that none is left.
const RunnerWaitSchema = z.object({
    repo: z.string(),
    branch: z.string(),
    workflow: z.string(),
    runId: z.number(),
    // What the runners did, as the forge says it.
    says: z.string(),
    at: z.number(),
    tries: z.number(),
    retryAt: z.number().optional(),
    left: z.boolean().optional(),
});
export type RunnerWait = Readonly<z.infer<typeof RunnerWaitSchema>>;

const RepairSchema = z.object({
    // Keyed "<repo>\n<branch>": only branches failing right now.
    failures: z.record(z.string(), CiFailureSchema).default({}),
    // Keyed like `failures`: the newest run of each workflow that passed on a main-line branch, so a failure an older run
    // reports afterwards is not taken for main's word.
    passes: z.record(z.string(), z.record(z.string(), z.number())).default({}),
    // Keyed by workspace repo: the runs re-run because the CI fleet, not the code, failed them, newest first.
    fleetReruns: z.record(z.string(), z.array(z.number())).default({}),
    // Keyed "<repo>\n<run id>".
    runnerWaits: z.record(z.string(), RunnerWaitSchema).default({}),
    // Keyed by fix conversation id: the step outside the repository its latest turn ended on (owner-steps.ts).
    ownerSteps: z.record(z.string(), OwnerStepKeptSchema).default({}),
    // (2026-12-22) Keyed by fix conversation id: the commit its latest turn said it pushed itself (owner-steps.ts).
    pushes: z.record(z.string(), z.object({ sha: z.string(), at: z.number() })).default({}),
    // (2027-01-01) Keyed "<repo>\n<workflow>": the release runs of a workflow that failed since one of it passed, newest first,
    // and for one that failed on what an earlier release did, that one's run (release-failures.ts).
    releases: z.record(z.string(), z.array(z.object({ runId: z.number(), branch: z.string(), at: z.number(), sameAs: z.number().optional() }))).default({}),
    // Whether what the daemon kept was taken over (repair.ts takeOver): asked once, whatever it answered.
    handedOver: z.boolean().default(false),
    // Keyed by workspace repo: the newest run id whose news was taken, from the feed or a catch-up.
    caughtUp: z.record(z.string(), z.number()).default({}),
    // (2026-12-21) Whether the `autoRepair` setting this extension had was carried onto its `pipeline-repair` job
    // (repair-switch.ts): made once, after which the stored setting is never read again.
    jobCarried: z.boolean().default(false),
});
type RepairState = z.infer<typeof RepairSchema>;
type Releases = RepairState["releases"];

export interface OwnerStepKept {
    readonly step: string;
    readonly at: number;
    // (2026-12-09) The computers the step waits on that were away as its turn ended, by connection key (device-return.ts).
    readonly away?: readonly string[] | undefined;
    // Which of them coming back set the agent going on this step, and when: once per step.
    readonly woke?: OwnerStepWoke | undefined;
}

export interface OwnerStepWoke {
    readonly device: string;
    readonly at: number;
}

export interface PushKept {
    readonly sha: string;
    readonly at: number;
}

export interface RepairStore {
    // The main-line branches whose CI fails now, keyed "<repo>\n<branch>".
    readonly failures: () => Promise<Readonly<Record<string, CiFailure>>>;
    // Changes one branch's failure; undefined forgets it. Answers the failure as it now stands.
    readonly failure: (repo: string, branch: string, change: (current: CiFailure | undefined) => CiFailure | undefined) => Promise<CiFailure | undefined>;
    // The newest run of each workflow that passed on the branch.
    readonly passes: (repo: string, branch: string) => Promise<Readonly<Record<string, number>>>;
    // Records a pass, keeping the newest per workflow.
    readonly recordPass: (repo: string, branch: string, workflow: string, runId: number) => Promise<void>;
    // Records a fleet re-run of the run, answering whether it is the first: false means it was re-run before.
    readonly fleetRerun: (repo: string, runId: number) => Promise<boolean>;
    // Whether the run was re-run for the fleet already, without recording anything.
    readonly fleetRerunDone: (repo: string, runId: number) => Promise<boolean>;
    // The runs the CI runners failed again, and changing one: undefined forgets it.
    readonly runnerWaits: () => Promise<readonly RunnerWait[]>;
    readonly runnerWait: (repo: string, runId: number, change: (current: RunnerWait | undefined) => RunnerWait | undefined) => Promise<void>;
    // The step outside the repository each CI fix agent's latest turn ended on, keyed by its conversation id.
    readonly ownerSteps: () => Promise<Readonly<Record<string, OwnerStepKept>>>;
    // Keeps one agent's step, or forgets it with undefined, answering whether anything changed. A step said again by a
    // later turn is kept afresh, its computers and its wake with it.
    readonly ownerStep: (conversationId: string, kept: OwnerStepKept | undefined) => Promise<boolean>;
    // (2026-12-09) Marks the agent's step, as said at `at`, woken by a computer coming back, or clears that with undefined;
    // answers whether it did. Marking a step already woken, or one a later turn replaced, does nothing.
    readonly ownerStepWoke: (conversationId: string, at: number, woke: OwnerStepWoke | undefined) => Promise<boolean>;
    // (2026-12-22) The commit each CI fix agent's latest turn pushed itself, keyed by its conversation id, and keeping one
    // agent's, or forgetting it with undefined.
    readonly pushes: () => Promise<Readonly<Record<string, PushKept>>>;
    readonly push: (conversationId: string, kept: PushKept | undefined) => Promise<void>;
    // (2027-01-01) The release runs that failed since their workflow last passed on one, and changing them.
    readonly releases: () => Promise<Releases>;
    readonly changeReleases: (change: (current: Releases) => Releases) => Promise<Releases>;
    // The newest run whose news was taken for the repository, and recording a newer one.
    readonly caughtUp: (repo: string) => Promise<number | undefined>;
    readonly catchUp: (repo: string, runId: number) => Promise<void>;
    // Takes over what the daemon kept, once: merged under what is here already, which is newer. Answers whether this was
    // the first time.
    readonly takeOver: (handed: () => Promise<CiRepairHandOver>) => Promise<boolean>;
    // (2026-12-21) Whether the `autoRepair` setting was carried onto the repair job, and the mark that it was.
    readonly jobCarried: () => Promise<boolean>;
    readonly markJobCarried: () => Promise<void>;
}

const keyOf = (repo: string, branch: string): string => `${repo}\n${branch}`;

// One conversation's record kept, or forgotten with undefined, and the newest `limit` of them all.
const keepNewest = <T extends { readonly at: number }>(records: Readonly<Record<string, T>>, id: string, kept: T | undefined, limit: number): Record<string, T> => {
    const { [id]: _previous, ...others } = records;
    const next: Record<string, T> = kept === undefined ? others : { ...others, [id]: kept };
    return Object.fromEntries(
        Object.entries(next)
            .toSorted(([, a], [, b]) => b.at - a.at)
            .slice(0, limit),
    );
};

// What the daemon kept, merged under what is here already, which is newer.
const takenUnder = (state: RepairState, taken: CiRepairHandOver): RepairState => ({
    ...state,
    failures: { ...taken.failures, ...state.failures },
    passes: { ...taken.passes, ...state.passes },
    fleetReruns: { ...taken.fleetReruns, ...state.fleetReruns },
    ownerSteps: { ...taken.ownerSteps, ...state.ownerSteps },
    handedOver: true,
});

const REPAIR_DOCUMENT = "repair.json";

export const repairStore = (api: Pick<ExtensionServerApi, "document">): RepairStore => {
    const file = api.document<RepairState>(REPAIR_DOCUMENT, {
        parse: (raw) => RepairSchema.safeParse(raw).data,
        fallback: () => RepairSchema.parse({}),
    });
    return {
        failures: async () => (await file.read()).failures,
        failure: async (repo, branch, change) => {
            const key = keyOf(repo, branch);
            const state = await file.update((current) => {
                const next = change(current.failures[key]);
                const { [key]: _previous, ...others } = current.failures;
                return { ...current, failures: next === undefined ? others : { ...others, [key]: next } };
            });
            return state.failures[key];
        },
        passes: async (repo, branch) => (await file.read()).passes[keyOf(repo, branch)] ?? {},
        recordPass: async (repo, branch, workflow, runId) => {
            await file.update((state) => {
                const key = keyOf(repo, branch);
                const known = state.passes[key] ?? {};
                return (known[workflow] ?? 0) >= runId ? state : { ...state, passes: { ...state.passes, [key]: { ...known, [workflow]: runId } } };
            });
        },
        fleetRerunDone: async (repo, runId) => ((await file.read()).fleetReruns[repo] ?? []).includes(runId),
        fleetRerun: async (repo, runId) => {
            let first = false;
            await file.update((state) => {
                const known = state.fleetReruns[repo] ?? [];
                if (known.includes(runId)) {
                    return state;
                }
                first = true;
                return { ...state, fleetReruns: { ...state.fleetReruns, [repo]: [runId, ...known].slice(0, FLEET_RERUNS_KEPT) } };
            });
            return first;
        },
        runnerWaits: async () => Object.values((await file.read()).runnerWaits),
        runnerWait: async (repo, runId, change) => {
            const key = `${repo}\n${runId}`;
            await file.update((state) => ({ ...state, runnerWaits: keepNewest(state.runnerWaits, key, change(state.runnerWaits[key]), RUNNER_WAITS_KEPT) }));
        },
        ownerSteps: async () => (await file.read()).ownerSteps,
        ownerStep: async (conversationId, kept) => {
            let changed = false;
            await file.update((state) => {
                if (kept === undefined && state.ownerSteps[conversationId] === undefined) {
                    return state;
                }
                changed = true;
                // Afresh: a step a later turn said again has not been woken for yet.
                const fresh = kept === undefined ? undefined : { step: kept.step, at: kept.at, ...opt("away", kept.away?.slice()) };
                return { ...state, ownerSteps: keepNewest(state.ownerSteps, conversationId, fresh, OWNER_STEPS_KEPT) };
            });
            return changed;
        },
        ownerStepWoke: async (conversationId, at, woke) => {
            let marked = false;
            await file.update((state) => {
                const kept = state.ownerSteps[conversationId];
                if (kept === undefined || kept.at !== at || (woke !== undefined && kept.woke !== undefined)) {
                    return state;
                }
                marked = true;
                const { woke: _before, ...rest } = kept;
                return { ...state, ownerSteps: { ...state.ownerSteps, [conversationId]: woke === undefined ? rest : { ...rest, woke } } };
            });
            return marked;
        },
        pushes: async () => (await file.read()).pushes,
        push: async (conversationId, kept) => {
            await file.update((state) =>
                kept === undefined && state.pushes[conversationId] === undefined
                    ? state
                    : { ...state, pushes: keepNewest(state.pushes, conversationId, kept, PUSHES_KEPT) },
            );
        },
        releases: async () => (await file.read()).releases,
        changeReleases: async (change) =>
            (
                await file.update((state) => {
                    const releases = change(state.releases);
                    return releases === state.releases ? state : { ...state, releases };
                })
            ).releases,
        caughtUp: async (repo) => (await file.read()).caughtUp[repo],
        catchUp: async (repo, runId) => {
            await file.update((state) => ((state.caughtUp[repo] ?? 0) >= runId ? state : { ...state, caughtUp: { ...state.caughtUp, [repo]: runId } }));
        },
        takeOver: async (handed) => {
            if ((await file.read()).handedOver) {
                return false;
            }
            const taken = await handed();
            let first = false;
            await file.update((state) => {
                if (state.handedOver) {
                    return state;
                }
                first = true;
                return takenUnder(state, taken);
            });
            return first;
        },
        jobCarried: async () => (await file.read()).jobCarried,
        markJobCarried: async () => void (await file.update((state) => (state.jobCarried ? state : { ...state, jobCarried: true }))),
    };
};
