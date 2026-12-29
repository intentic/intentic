import { consumeInbox, type ListenerEntry, listenerInboxRows, type WorkspaceEntry, workspaceInboxRows } from "./durable/inbox-store.js";
import { resumeListenerInbox } from "./listeners.js";
import { resumeWorkspaceInbox } from "./workspace-events.js";
import type { RestartResume } from "../agent/run/turn/recovery/restart-resume-policy.js";
import { restartCostNow } from "../agent/run/turn/turn-resume.js";
import { type CutRunEnd, endedAnswered, recordCutRun } from "./durable/cut-run.js";
import { consumeEntry, type JournalEntry, resumeBars, spendAttempt } from "../store/journals/turn-journal.js";
import type { Services } from "../composition.js";
import { defineInFlight } from "../seams/restart/in-flight.js";
import { opt, present } from "../opt.js";
import { channelAnswerSink } from "../extensions/listener/listener-outbox.js";
import { fireOnThread } from "./fire/automation-fire.js";
import { resumable } from "./scheduler.js";
import type { ThreadFireOptions, ThreadPlace } from "./fire/fire-options.js";

type JournalledFire = Extract<JournalEntry, { kind: "automation" }>;

// A fire admitted but not yet run when the daemon stopped: it never started, so nothing was interrupted, and it runs
// as it was admitted, its own gates and all.
const queued = (entry: JournalledFire): boolean => entry.state === "queued";

// What the re-fire is handed of the fire it replaces: the trigger inputs it was snapshotted with, and the lane its
// sender's rule decided, so a stranger put on a narrow role comes back on that role rather than the automation's.
// An interrupted fire's lane approval was answered when it first ran, so its re-fire asks for none; a queued one's was not.
// `told`: what a cut run's re-fire is told besides the restart itself; nothing for a queued one, which was never running.
const refireOptions = (entry: JournalledFire, told: string | undefined): ThreadFireOptions => {
    const attempts = queued(entry) ? entry.attempts : entry.attempts + 1;
    // The cut run is written down and over: the row is the re-fire's own run's from here.
    const { run: _cut, ...row } = entry;
    return {
        // It waits behind whatever runs, rather than being dropped as overlapping: it is owed its run.
        overlap: "queue",
        // Only the approval gate is skipped on an interrupted fire, since the wake was already past it; a held wake's
        // replay was past the guard too.
        ...opt("cleared", queued(entry) || entry.cleared === "both" ? entry.cleared : "approval"),
        // Its own journal row, so the re-fire runs under it rather than admitting a second.
        admission: { ...row, attempts },
        attempts,
        ...opt("cut", queued(entry) ? undefined : { told }),
        ...present({
            observed: entry.observed,
            late: entry.late,
            held: entry.held,
            allowedTools: entry.allowedTools,
            payload: entry.payload,
            origin: entry.origin,
            inputs: entry.inputs,
            title: entry.title,
            lane: entry.lane && { actsAs: entry.lane.actsAs, ...opt("runAs", entry.lane.runAs), requireApproval: queued(entry) && entry.lane.requireApproval },
        }),
    };
};

// The conversation the re-fire continues: the one it was cut on, on the thread and provider session it belonged to, so
// the thread is settled after it like the original would have been and its next message resumes the same session: the one
// the run had reached, where its runtime had named it. A queued fire whose id was only minted at admission has no seat
// yet, and runs as a fresh fire would.
const refirePlace = (entry: JournalledFire): ThreadPlace => ({
    key: entry.thread,
    conversationId: queued(entry) && entry.minted === true ? undefined : entry.conversationId,
    sessionId: entry.sessionId,
});

const CUT = "the sandbox restarted while this run was in flight";
const CUT_STOPPED = "it was stopped, and the sandbox restarted before the stop had finished; it does not run again";

// Records the interruption in the automation's own history. A queued fire never started.
const recordInterrupted = async (services: Services, entry: JournalledFire, now: number, detail: string = CUT): Promise<void> => {
    await services.automations
        .recordRun(entry.automationId, {
            at: now,
            outcome: "interrupted",
            detail,
            conversationId: entry.conversationId,
        })
        .catch((error: Error) => services.logger.warn({ err: error, automation: entry.automationId }, "interrupted run not recorded"));
};

// Fires it again on the thread it belonged to, its answer going where the original's would have: the gateway channel's
// thread (the requester's live stream died with the daemon), a Visitor chat's outbox through its extension's gateway. Answers once the fire is admitted,
// so the next entry is admitted behind it and queued fires keep their order; the run itself is not waited for.
const refire = (services: Services, automation: Parameters<typeof fireOnThread>[1], entry: JournalledFire, told: string | undefined): Promise<void> => {
    // Only a message from a place (a Visitor chat, a channel) has somewhere to be answered.
    const sink = entry.origin?.channelId === undefined ? undefined : channelAnswerSink(services, entry.origin);
    return new Promise<void>((resolve) => {
        void fireOnThread(services, automation, refirePlace(entry), { ...refireOptions(entry, told), ...opt("stream", sink?.stream), accepted: async () => resolve() })
            .then(async () => {
                resolve();
                await sink?.settled();
            })
            .catch((error: Error) => {
                resolve();
                services.logger.error({ err: error, automation: entry.automationId }, "interrupted fire failed to resume");
            });
    });
};

// A cut run that is not run again, whoever or whatever says so: what it had done on its conversation's record, closed as
// `end` says, and its row taken off.
const leaveCut = async (services: Services, entry: JournalledFire, end: CutRunEnd): Promise<void> => {
    await recordCutRun(services, entry, end);
    await consumeEntry(services, entry);
};

// Whether a cut run is over for good: a turn of the turn journal carries its wake on, a stop had landed on it, or it had
// answered and only its row was left. Each leaves the row off and nothing run, so no wake is run twice and no answer
// given twice.
const overAlready = async (services: Services, { entry, carriedOn }: CutFire, now: number): Promise<boolean> => {
    const said = { automation: entry.automationId, conversationId: entry.conversationId, ...opt("previousRun", entry.run?.id) };
    if (carriedOn) {
        await consumeEntry(services, entry);
        services.logger.info(said, "interrupted fire not resumed: a turn of its conversation carries it on");
        return true;
    }
    if (entry.run?.stopped === true) {
        await recordInterrupted(services, entry, now, CUT_STOPPED);
        await leaveCut(services, entry, "stopped");
        services.logger.info(said, "interrupted fire not resumed: it had been stopped before the restart");
        return true;
    }
    if (await endedAnswered(services, entry)) {
        await recordInterrupted(services, entry, now);
        await consumeEntry(services, entry);
        services.logger.info(said, "interrupted fire not resumed: its run had ended and is on the record");
        return true;
    }
    return false;
};

// One journalled fire: an interrupted one recorded so, then re-fired or left so; a queued one run as admitted.
const resumeFire = async (services: Services, cut: CutFire, now: number, policy: RestartResume, cost: string | undefined): Promise<void> => {
    const { entry } = cut;
    if (!queued(entry)) {
        if (await overAlready(services, cut, now)) {
            return;
        }
        await recordInterrupted(services, entry, now);
        const { spent, stale } = resumeBars(entry, now);
        if (!policy.resume || spent || stale) {
            await leaveCut(services, entry, "interrupted");
            services.logger.info({ entry: entry.kind, spent, stale, autoResumeOnRestart: policy.resume }, "interrupted turn not resumed: the interruption stands on the record");
            return;
        }
    }
    // Re-fires through fireAutomation, the same road an approved wake takes, re-reading the prompt in case it changed.
    const automation = await services.automations.get(entry.automationId);
    if (automation === undefined || !resumable(automation)) {
        // Consumed rather than kept: it can never fire, and keeping it would fabricate a second run next boot.
        await (queued(entry) ? consumeEntry(services, entry) : leaveCut(services, entry, "interrupted"));
        services.logger.info({ automation: entry.automationId }, "interrupted fire not resumed, the automation is gone or disabled");
        return;
    }
    let told: string | undefined;
    if (!queued(entry)) {
        // Spent before its cut run goes on the record: a row still unspent beside a run on the record is one that had ended
        // by itself (endedAnswered), at this boot and the next.
        await spendAttempt(services, entry);
        const said = await recordCutRun(services, entry, "resuming");
        told = [cost, said].filter((part) => part !== undefined).join("\n");
    }
    // A one-time wake is switched off once its fire is admitted; a crash in between must not leave the tick to fire it
    // a second time beside this replay.
    if (automation.trigger.kind === "once" && automation.enabled) {
        await services.automations.setEnabled(automation.id, false);
    }
    // A released hold whose release died between journalling and taking the hold out: the yes was given, the hold goes.
    if (entry.held !== undefined) {
        await services.heldWakes.remove(entry.held);
    }
    await refire(services, automation, entry, told);
    services.logger.info({ automation: entry.automationId, queued: queued(entry) }, "restart auto-refire fired");
};

// A fire that was held for approval after its admission was journalled: the hold is what stands, and its release
// replays it, so the admission row is only a leftover. A hold this build cannot read still stands.
const heldSince = async (services: Services, entry: JournalledFire): Promise<boolean> => {
    if (entry.id === undefined || entry.held !== undefined) {
        return false;
    }
    const hold = await services.heldWakes.get(entry.id).catch((error: Error) => {
        services.logger.warn({ err: error, automation: entry.automationId }, "held wake unreadable at boot, its admission is left to the hold");
        return true;
    });
    return hold !== undefined;
};

// Every fire the journal holds when the gate opens is one the daemon died under (bootstrap/restart/in-flight-kinds.ts), beside the
// engine's own turns (agent/run/turn/turn-resume.ts). Each entry is consumed or spent before it fires, so a fire that
// kills the daemon can't loop the boot. Interrupted fires and queued ones come back in the order they were admitted. The
// inbox rows a journalled fire already took over are dropped first; the inbox kind after this one never read them.
export const interruptedFiresInFlight = defineInFlight({
    name: "automation fires",
    read: async (services: Pick<Services, "turnJournal">) => cutFiresOf(await services.turnJournal.list()),
    recover: async (services: Services, left, resume) => recoverCutFires(services, left, resume),
});

// A fire as the boot found it. `carriedOn`: a turn of the turn journal began in its conversation after it, both read before
// either is recovered. One of the two runs there at a time and a fire's own turn is never journalled, so that turn came once
// the fire's run was over: its ladder had moved the wake onto it, and the fire's row was only still to go. Not one that
// began before it, kept for a record that still refuses it, nor one journalled as settled, which is over itself.
interface CutFire {
    readonly entry: JournalledFire;
    readonly carriedOn: boolean;
}

export const cutFiresOf = (journal: readonly JournalEntry[]): CutFire[] => {
    const began = new Map(journal.flatMap((entry) => (entry.kind === "turn" && entry.run?.settled !== true ? [[entry.turn.conversationId, entry.startedAt] as const] : [])));
    return journalledFires(journal).map((entry) => ({ entry, carriedOn: !queued(entry) && (began.get(entry.conversationId) ?? 0) >= entry.startedAt }));
};

// `cost`: what the restart cost the runs it cut, as a cut turn is told (cut-turns.ts); read off this boot's marker.
export const recoverCutFires = async (
    services: Services,
    left: readonly CutFire[],
    resume: RestartResume,
    now: number = Date.now(),
    cost: string | undefined = restartCostNow(),
): Promise<void> => {
    await consumeInbox(services, left.flatMap(({ entry }) => entry.inboxIds ?? []));
    for (const cut of left) {
        if (await heldSince(services, cut.entry)) {
            await consumeEntry(services, cut.entry);
            continue;
        }
        await resumeFire(services, cut, now, resume, cost);
    }
};

const journalledFires = (entries: readonly JournalEntry[]): JournalledFire[] => entries.filter((entry): entry is JournalledFire => entry.kind === "automation");

// What still waited in the inboxes when the daemon stopped, a listener message in its debounce or behind a running fire, a
// workspace event in its chore's queue, less what a journalled fire already carries: it goes back where it waited, in
// arrival order, after the fires. A failure is logged, and the rows stay for the next boot.
type InboxRow = { readonly listener: ListenerEntry } | { readonly workspace: WorkspaceEntry };

export const automationInboxesInFlight = defineInFlight({
    name: "automation inboxes",
    read: async (services: Pick<Services, "config" | "logger" | "turnJournal">): Promise<readonly InboxRow[]> => {
        // The journal only names the rows a cut fire carries. Unreadable, no fire is re-fired this boot (the kind above
        // reads nothing), so none carries any and every row goes back (2026-10-21: its throw had kept them all waiting).
        const journal = await services.turnJournal.list().catch((error: Error): JournalEntry[] => {
            services.logger.warn({ err: error }, "turn journal: unreadable at boot, every waiting inbox row is replayed");
            return [];
        });
        const carried = new Set(journalledFires(journal).flatMap((entry) => entry.inboxIds ?? []));
        const [listener, workspace] = await Promise.all([listenerInboxRows(services), workspaceInboxRows(services)]);
        return [
            ...listener.filter((row) => !carried.has(row.id)).map((row) => ({ listener: row })),
            ...workspace.filter((row) => !carried.has(row.id)).map((row) => ({ workspace: row })),
        ];
    },
    recover: async (services: Services, left) => {
        const listener = left.flatMap((row) => ("listener" in row ? [row.listener] : []));
        const workspace = left.flatMap((row) => ("workspace" in row ? [row.workspace] : []));
        await resumeListenerInbox(services, listener).catch((error: Error) => services.logger.error({ err: error }, "listener inbox could not be replayed"));
        await resumeWorkspaceInbox(services, workspace).catch((error: Error) => services.logger.error({ err: error }, "workspace-event inbox could not be replayed"));
    },
});
