import { keyedLock } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { BoundedMap } from "@intentic/base/held";
import type { Disposable, ExtensionServerApi, ServerActivation, ToolDefinition } from "@intentic/extension-api";
import type { CiFeedEvent, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { z } from "zod";
import { boardRoute } from "./board.js";
import { type BranchFixer, branchFixer } from "./branch-fixer/branch-fixer.js";
import { daemonOf, type PipelinesDaemon } from "./daemon.js";
import { deviceReturned, presenceWatch } from "./owner-steps/device-return.js";
import { PIPELINE_FIX, PIPELINE_REPAIR } from "./ci-fix.js";
import { ciLogsRoot } from "./job-logs.js";
import { type Logger, loggerOf, type LogFields } from "./log.js";
import { fixerSettled, heardCi, resetMainFixer, resumeMainFixer, taken } from "./main-fixer.js";
import { mainKnown, mainText } from "./main-known.js";
import { ownerStepSettled, pushSettled } from "./owner-steps/owner-steps.js";
import type { Repair } from "./repair.js";
import { repairStore } from "./repair-store.js";
import { carryAutoRepair, mainLinesClaim, repairSwitch } from "./repair-switch/repair-switch.js";

/* THE PIPELINES EXTENSION'S BACKEND (2026-11-26): main's one fix agent and the Pipelines board's backend, the daemon's ci/
   until then. It hears CI on its own event stream (`ci`), its fix agents' runs ending (`run`), and (2026-12-09) the
   owner's computers coming and going (`devices`); keeps its streaks in its own record, which it takes over from the
   daemon once (POST /ci/repair/hand-over); claims main lines' failures while main's repair starts by itself, so no `ci`
   automation listening on every branch starts a second agent on main (POST /ci/main-lines/claim); holds work while a
   run's failures wait to be handed over; serves the board's routes under its namespace; and answers `agents ci` with its
   `main_failures` tool, which the turn's shell reaches through the daemon's tools door. (2026-12-21) It also tells the
   sandbox which failing branches that are no main line are owed a fix agent nobody pressed for (branch-fixer.ts). CI
   ingestion (the webhook, the poller, the forge clients, the feed) stays the daemon's.

   (2026-12-21) Main's repair is a job of its own, `pipeline-repair`, and that job being on a rung of the model ladder
   (Sandbox ▸ Agent ▸ Jobs) is the owner's one switch for it, as `pipeline-fix` being on one is the branches'
   (repair-switch/repair-switch.ts); the `autoRepair` setting it asked until then is carried onto the job once and is
   gone. The claim follows the switch: claimed while the job is on a rung, let go while it is on none, sent at
   activation and again whenever the answer flips. No event says a job moved on the Jobs page, so the answer is read
   again (kept a few seconds) at each frame of the CI feed and each settled run: a failing run's own frames while it is
   still going bring the claim up to date before its failure arrives.

   Activation, in order: the carry; what the daemon kept of main's repair taken over; the claim; the catch-up with what
   main did while nothing was heard; then the sandbox told of the failing branches. The switch answers nothing before the
   carry is done. */

// Runs the feed told of, kept for what a job's own frame does not say of its run; the newest this many.
const RUNS_KEPT = 500;
const PUSH_FIXES = "pushFixes";
const PUSH_BRANCH_FIXES = "pushBranchFixes";

// The tool `agents ci` calls (bin/agents, through POST /tools/pipelines): what main's CI is known to fail on, its rows and
// words, and what the sandbox's own test runs saw fail at main.
export const MAIN_FAILURES_TOOL = "main_failures";

const repoOf = (event: CiFeedEvent): string => (event.kind === "run" ? event.run.repo : event.repo);

// Work that runs on its own clock: a failure is logged, never thrown at the stream or the route that set it going.
const inBackground = (logger: Logger, message: string, work: () => Promise<void>, fields: LogFields = {}): void => {
    void (async () => {
        try {
            await work();
        } catch (error) {
            logger.warn({ ...fields, err: errorMessage(error) }, message);
        }
    })();
};

// One of the owner's two push settings, as the settings say it now; on until they say otherwise, as its default is.
const settingOn = (api: Pick<ExtensionServerApi, "settings">, setting: typeof PUSH_FIXES | typeof PUSH_BRANCH_FIXES): Promise<boolean> =>
    api.settings.get().then(
        (values) => values[setting] !== false,
        () => true,
    );

// Whether a fix agent pushes its own fix. Never in a hands-off sandbox, whatever the setting: it refuses the push, and sends
// what lands itself (until 2026-12-30 the agents there were told to push all the same, and reported the refusal).
const pushesOn = async (api: Pick<ExtensionServerApi, "settings">, daemon: Pick<PipelinesDaemon, "handsOff">, setting: Parameters<typeof settingOn>[1]): Promise<boolean> =>
    (await settingOn(api, setting)) && !(await daemon.handsOff().catch(() => false));

// The tool the one inbox server lists CI's findings through (`contributes.tools.inbox`), 2026-12-19.
const FINDINGS_TOOL = "findings";
const FindingsArgsSchema = z.object({ owed: z.boolean().optional(), where: z.string().optional() });

// This extension's tools, reached through the turn's inbox server and its shell, never mounted on their own: what main's CI
// is known to fail on, as the inbox's CI findings (words) and as `agents ci` reads it (JSON).
const toolsOf = (repair: Repair): readonly ToolDefinition[] => [
    {
        name: FINDINGS_TOOL,
        description:
            "What main's CI is known to fail on now, in words, from the runs this sandbox already heard (no forge is asked): each failing job with its run, commit and what its log named, and the fix agent that has it. `where` keeps one repository; `owed` only the failing lines.",
        inputSchema: z.toJSONSchema(FindingsArgsSchema),
        effect: "read",
        call: async (args) => {
            const input = FindingsArgsSchema.parse(args ?? {});
            const known = await mainKnown(repair);
            if (input.owed !== true && input.where === undefined) {
                return known.text;
            }
            const kept = known.branches.filter((branch) => (input.where === undefined || branch.repo === input.where) && (input.owed !== true || branch.state === "failing"));
            return mainText(kept, Date.now());
        },
    },
    {
        name: MAIN_FAILURES_TOOL,
        description:
            "What main's CI is known to fail on now, from the runs this sandbox already heard (no forge is asked): each failing job with the run, commit and time it was read, and the failing tests and errors its log named; then what this sandbox's own test runs on clean trees at main commits saw fail. Ask it BEFORE re-running main to tell whether a failure is yours. Answers JSON: `text`, the words, and the rows.",
        inputSchema: { type: "object", properties: {} },
        effect: "read",
        call: async () => JSON.stringify(await mainKnown(repair)),
    },
];

// Every run the feed told of, newest kept: what a job's own frame does not say of its run (what set it off).
const runMemory = () => {
    const runs = new BoundedMap<string, PipelineRun>(RUNS_KEPT);
    return {
        known: (repo: string, runId: number): PipelineRun | undefined => runs.get(`${repo}\n${runId}`),
        remember: (event: CiFeedEvent): void => {
            if (event.kind === "run") {
                runs.set(`${event.run.repo}\n${event.run.runId}`, event.run);
            }
        },
    };
};

// What main's fix agent hears: CI, one repository's news in the order it was heard, each after the last is done with
// (whether a run fixed or broke a streak is read against what the run before it left), a gap caught up from the forge;
// its fix agents' runs ending; (2026-12-09) the owner's computers coming and going, each one back for long enough handed
// to the fix agent whose owner step waited on it (device-return.ts). Each frame of the CI feed and each settled turn also
// brings the claim on main lines up to where the repair job sits now (`claim`). Which failing branches are owed an agent
// (branch-fixer.ts) may move with the same: a run that finished on a branch that is no main line, a gap and one of this
// extension's fix conversations settling.
const listen = (api: ExtensionServerApi, repair: Repair, memory: ReturnType<typeof runMemory>, branches: BranchFixer, claim: () => Promise<void>): Disposable[] => {
    const inOrder = keyedLock<string>();
    const { logger } = repair;
    const claimKept = (): void => inBackground(logger, "ci repair: the claim on main lines could not be changed", claim);
    const presence = presenceWatch((device) => {
        inBackground(logger, "ci repair: a computer back could not be told to main's fix agent", () => deviceReturned(repair, device), { device });
    });
    return [
        { dispose: presence.dispose },
        api.events.onDevices(({ connected }) => presence.heard(connected)),
        api.events.onCi((events) => {
            claimKept();
            if (events.length === 0) {
                inBackground(logger, "ci repair: catching up after a gap failed", () => resumeMainFixer(repair));
                repair.desks[PIPELINE_FIX].owedChanged();
                return;
            }
            for (const event of events) {
                memory.remember(event);
                inBackground(
                    logger,
                    "ci repair: what CI said could not be read",
                    () =>
                        inOrder(repoOf(event), async () => {
                            await heardCi(repair, event);
                            await taken(repair, event);
                        }),
                    { repo: repoOf(event) },
                );
                inBackground(logger, "ci branch fix: what CI said could not be read", () => branches.heard(event), { repo: repoOf(event) });
            }
        }),
        api.events.onRunSettled((settled) => {
            claimKept();
            inBackground(logger, "ci repair: a settled turn could not be read", () => fixerSettled(repair, settled));
            inBackground(logger, "ci fix: a settled turn's owner step could not be kept", () => ownerStepSettled(repair, settled));
            inBackground(logger, "ci fix: the commit a settled turn pushed could not be kept", () => pushSettled(repair, settled));
            branches.settled(settled.conversationId);
        }),
    ];
};

export const activateServer = (api: ExtensionServerApi): ServerActivation => {
    const logger = loggerOf(api.log);
    const daemon = daemonOf(api.daemon);
    const memory = runMemory();
    const store = repairStore(api);
    // Begun before anything can ask the switch, whose every answer waits for it.
    const carried = carryAutoRepair({ daemon, store, logger, stored: () => api.settings.get() });
    // What went wrong with getting going, said on the Extensions row.
    let trouble: string | undefined;
    // Each job a source of its own. Main's repair names nothing owed: when it starts is its own policy (main-fixer.ts).
    const desks = {
        [PIPELINE_FIX]: api.problems.source({ job: PIPELINE_FIX, owed: () => branches.owed() }),
        [PIPELINE_REPAIR]: api.problems.source({ job: PIPELINE_REPAIR }),
    };
    const repair: Repair = {
        daemon,
        desks,
        store,
        logger,
        activity: (row) => api.activity.append(row),
        repairOnLadder: repairSwitch({ daemon, logger, carried }),
        // Read at each start and each word to the agent, so a switch flipped mid-failure holds from its next turn.
        pushFixes: () => pushesOn(api, daemon, PUSH_FIXES),
        pushBranchFixes: () => pushesOn(api, daemon, PUSH_BRANCH_FIXES),
        knownRun: memory.known,
        hold: (label) => api.work.hold(label),
        at: (at, label, run) => api.work.at(at, label, run),
        logsRoot: ciLogsRoot(),
    };
    // Main lines' failures are this extension's while the repair job is on a rung, and every `ci` automation's while it
    // is on none.
    const claim = mainLinesClaim(repair);
    const branches = branchFixer(repair);
    const listening = listen(api, repair, memory, branches, claim);
    api.routes.mount((request) => boardRoute(repair, request, api.caller(request)));
    api.tools.serve(() => toolsOf(repair));
    // The setting carried onto the job, once; what the daemon kept taken over, once; main lines claimed as the job is
    // placed; then caught up with what main did while nothing was heard.
    void (async () => {
        try {
            await carried;
            if (await repair.store.takeOver(() => daemon.handOverRepair())) {
                logger.info({}, "ci repair: what the daemon kept of main's repair was taken over");
            }
            await claim();
            await resumeMainFixer(repair);
        } catch (error) {
            trouble = `main's repair could not get going: ${errorMessage(error)}`;
            logger.warn({ err: errorMessage(error) }, "ci repair: the backend could not take over or catch up");
        }
        // Then the branches that failed while nothing was heard.
        desks[PIPELINE_FIX].owedChanged();
    })();
    return {
        deactivate: () => {
            for (const each of [...listening, ...Object.values(desks)]) {
                each.dispose();
            }
            resetMainFixer();
        },
        health: () => (trouble === undefined ? { state: "ok" } : { state: "degraded", detail: trouble }),
    };
};
