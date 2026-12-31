import { HELD_RUNS } from "../../agent/run/held/held.js";
import { heldEngineOf, heldTerminalOf } from "../../agent/run/held/held-turn.js";
import { endHeld, type HeldRecord, heldRecords, stillRuns } from "../../sessions/held-files.js";
import { adoptBackgroundJobs } from "../../agent/tools/jobs/background-adoption.js";
import { sparedJails } from "../../agent/tools/jobs/jailed/jailed-jobs.js";
import type { Services } from "../../composition.js";
import { rebuilt } from "../../seams/rebuilt-parts.js";
import { defineInFlight } from "../../seams/restart/in-flight.js";
import { type HeldAgents, type SparedJail, sweepEarlierGenerations } from "../../system/boot/generation-sweep.js";
import type { JournalledTurn } from "../../store/journals/turn-journal.js";
import type { ScannedProcess } from "../../system/resources/process-scan.js";
import { panePids } from "../../terminal/terminal-session.js";
import type { BootPhase } from "../boot-phase.js";

// THE AGENTS THAT OUTLIVED THE LAST DAEMON (agent/run/held), as the boot meets them: spared by the sweeps of what an
// earlier daemon left running, taken over turn by turn as the cut turns are recovered (recovery/cut-turns.ts), and ended
// with everything they left running where no turn took them.

/** The held agents this boot may go on with, for the sweeps to spare, and the terminals their commands run in. */
export const heldAtBoot = async (services: Pick<Services, "turnJournal" | "logger" | "adapters">): Promise<HeldAgents & { readonly terminals: readonly string[] }> => {
    const none = { pids: new Set<number>(), owners: new Set<string>(), terminals: [] };
    const { turnJournal, logger } = services;
    if (!rebuilt("held-agents")) {
        return none;
    }
    try {
        const records = (await heldRecords()).flatMap(({ record }) => (record !== undefined && stillRuns(record.holder) && heldEngineOf(services, record.runtime) !== undefined ? [record] : []));
        if (records.length === 0) {
            return none;
        }
        const turns = (await turnJournal.list()).flatMap((entry) => (entry.kind === "turn" && goesOn(entry) ? [entry] : []));
        const runs = new Set(turns.map((entry) => entry.run?.id));
        const runtimes = new Map(records.map((record) => [record.run, record.runtime]));
        const terminals = turns.flatMap((entry) => heldTerminalOf(services, entry.run === undefined ? undefined : runtimes.get(entry.run.id), entry.sessionId) ?? []);
        return { ...agentsOf(records.filter((record) => runs.has(record.run))), terminals };
    } catch (error) {
        logger.warn({ err: error }, "boot: the agents held over the restart could not be read, so they are ended and their turns run again");
        return none;
    }
};

// Not one that was over, or stopped, but for its record: nobody goes on with its agent.
const goesOn = ({ run }: JournalledTurn): boolean => run !== undefined && run.settled !== true && run.stopped !== true;

const agentsOf = (records: readonly HeldRecord[]): HeldAgents => ({
    pids: new Set(records.flatMap(({ holder, anchor, server }) => [holder, anchor, server, server?.relay].flatMap((spared) => (spared === undefined ? [] : [spared.pid])))),
    owners: new Set(records.map((record) => record.conversationId)),
});

/** Ends what an earlier daemon left running outside tmux, but for the agents in `held` and what their turns run. */
export const endEarlierRuns = async ({ logger, role, services }: Pick<BootPhase, "logger" | "services"> & { readonly role: Pick<BootPhase["role"], "roots"> }, held: HeldAgents): Promise<void> => {
    // A jail's jobs are on a tmux server of its own, so the jails that still hold one are named to it: none by a daemon that
    // will not take them back (jobs-in-flight.ts jailedJobsInFlight).
    const jails = (scanned: readonly ScannedProcess[]): Promise<readonly SparedJail[]> =>
        sparedJails(services.config.historyRoot, scanned).catch((error: unknown) => {
            logger.warn({ err: error }, "boot: the background jobs left in jails could not be read, so every jail of an earlier run is ended");
            return [];
        });
    await sweepEarlierGenerations({ logger, held, panePids: async () => new Set((await panePids()).keys()), ...(role.roots ? { jails } : {}) });
};

// Read before the gate opens, so every record is an earlier daemon's; run or not, with the switch on or off.
export const heldAgentsInFlight = defineInFlight({
    name: "held agents",
    claim: "container",
    read: () => heldRecords(),
    recover: async (services: Services, left) => {
        const { conversations, logger } = services;
        const taken = conversations.holdings(HELD_RUNS);
        const still = new Set((await heldRecords()).map(({ run }) => run));
        for (const { run, record } of left.filter((agent) => still.has(agent.run) && !taken.has(agent.run))) {
            await endHeld(run, record);
            if (record !== undefined) {
                void adoptBackgroundJobs(conversations, record.conversationId, logger, { cut: true });
            }
            logger.info({ run, conversationId: record?.conversationId }, "held agents: an agent the restart left at work was not gone on with, so it was ended");
        }
        // A server that outlived the restart keeps the sessions of turns nobody goes on with (runtimes/opencode/held).
        const sessions = left.some(({ record }) => record?.server !== undefined) ? await services.openCode.left?.() : undefined;
        await sessions?.recovered();
        // What those that ended had started outlived the boot's sweep, which spared it with them.
        if (left.some(({ run }) => !taken.has(run))) {
            const held = agentsOf(left.flatMap(({ run, record }) => (record !== undefined && taken.has(run) ? [record] : [])));
            // That server is in use by now, for the turns that ran again as well.
            await endEarlierRuns({ logger, role: { roots: true }, services }, sessions === undefined ? held : { ...held, pids: new Set([...held.pids, sessions.server.pid]) });
        }
    },
});
