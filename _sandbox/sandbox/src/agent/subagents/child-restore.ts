import { errorMessage } from "@intentic/base/errors";
import type { Services } from "../../composition.js";
import { liveRunOf } from "../../conversations/actor/conversation-holdings.js";
import { heldReopen } from "../../conversations/actor/limit-booking.js";
import { supervisorOf } from "../../auth/principal.js";
import { bookedRerunWords, sayToParent } from "../../conversations/land/child-lands.js";
import { opt } from "../../opt.js";
import { defineInFlight } from "../../seams/restart/in-flight.js";
import { bindChildFile, CHILDREN, keepChild, ledgerOf, parentOf, SEATS, settleChild } from "./child-records.js";
import type { SubagentWait } from "@intentic/sandbox-contract/schemas/subagent-wait";
import { restartedWords, stoppedWords } from "@intentic/sandbox-contract/events/child-news";
import { childRecordOf, childRouting, taskLine } from "./child-spec.js";
import { type ChildRecord, followAdopted, resumeHeldChild, rosterHandle, startUnread } from "./children.js";
import { gatheredEndings, type TellEnding } from "./final-endings.js";
import { labelOf } from "./child-gates.js";
import { pauseChild, pausedOn } from "./paused-children.js";
import { restoredFate, type SpawnedChild, specFromFile, UNREADABLE } from "./spawned-children.js";
import { afterSummary } from "./starting/child-after.js";
import { type RestoredChildRow, restoreSpawnedChild } from "./roster-restore.js";

// A parent's children brought back at boot from their own files (spawned-children.ts), before any turn the restart cut
// can resume, and the ones a restart cut settled once the turns that came back are running (bootstrap/restart/in-flight-kinds.ts runs
// both kinds, in that order, over the files as an earlier process left them).

// What a restored child's row says while the boot waits to see whether the turn a restart cut comes back.
const RESTARTED_SUMMARY = "The sandbox restarted during its turn: waiting to see whether the turn resumes.";

// What stopped a child whose turn a restart cut, when the sandbox booked that turn again: the pause its file had, else this.
const RESTARTED = "The sandbox restarted during its turn.";

// Why a restored child whose turn did not come back stays stopped, as its row and its parent read it.
const RESTART_CUT = "The sandbox restarted during its turn and did not pick the turn back up. Its work so far stays in its worktree.";
const restartCutPause = (failure: string): string =>
    `${failure} The sandbox restarted before the re-run it had booked, so it is not coming back by itself.`;

// A child's record as its file brings it back: nothing running yet, since a turn that resumes is adopted (adoptChildTurn).
const restoredRecord = (entry: SpawnedChild): ChildRecord => {
    const kid = childRecordOf(specFromFile(entry.spec), entry.depth);
    kid.startedAt = entry.startedAt;
    kid.opened = entry.opened;
    kid.briefRead = entry.briefRead ?? entry.opened;
    kid.report = entry.report;
    kid.ended = entry.ending?.status;
    kid.result = entry.result;
    kid.turns = entry.turns;
    kid.startHold = entry.startHold;
    kid.after = entry.startHold?.after;
    return kid;
};

// What a held start waits on, as far as its file says; its hold, armed again, says the figures (resumeHeldChild).
const restoredWait = (hold: SpawnedChild["startHold"]): SubagentWait => {
    switch (hold?.kind) {
        case "after":
            return { on: "siblings", ids: hold.after ?? [] };
        case "seat":
            return { on: "seat" };
        case "start":
            return { on: "owner" };
        default:
            return { on: "allowance", accounts: [] };
    }
};

// Its roster row as its file brings it back. An ending from before the restart counts as handed over, so a wait on "any"
// does not hand it out again; a wait naming the child still answers with it.
const restoredRow = (id: string, entry: SpawnedChild): RestoredChildRow => {
    const spec = specFromFile(entry.spec);
    const { provider, model } = childRouting(spec);
    const birth = { id, description: taskLine(spec), agentType: labelOf(provider), provider, model, spawnDepth: entry.depth, startedAt: entry.startedAt };
    if (entry.state === "held") {
        const after = entry.startHold?.kind === "after" ? entry.startHold.after : undefined;
        return { ...birth, status: "pending", summary: after === undefined ? `Waiting to start: ${entry.startHold?.kind ?? "unknown hold"}.` : afterSummary(after), waits: restoredWait(entry.startHold) };
    }
    if (entry.state === "running") {
        return { ...birth, status: "pending", summary: RESTARTED_SUMMARY, waits: { on: "restart" } };
    }
    // Still paused, as its file says, until the boot looks whether its re-run came back (settleCutChild): no watch yet.
    if (entry.state === "paused") {
        return { ...birth, status: "paused", summary: `Paused, not finished. ${entry.pausedOn ?? ""}`.trim(), ...opt("error", entry.pausedOn), ...opt("wall", entry.pausedOn) };
    }
    const ending = entry.ending;
    return {
        ...birth,
        status: ending?.status ?? "completed",
        endedAt: ending?.at ?? entry.at,
        ...opt("summary", ending?.summary),
        ...opt("error", ending?.error),
        ...opt("verification", ending?.verification),
    };
};

// One child on file put back, or struck off and why. Its file was written by an earlier process (the gate was shut when
// it was read), so nothing in this one holds it yet.
const restoreOne = (services: Services, entry: SpawnedChild & { readonly id: string }, now: number): void => {
    const child = services.agents.entry(entry.id);
    const parent = services.agents.entry(entry.parent);
    // The registry holds what this build could read; the database also names the rows it could not.
    const absent = (id: string) => (services.conversationUnits.owners.has(id) ? UNREADABLE : undefined);
    const fate = restoredFate(
        entry,
        {
            child: child === undefined ? absent(entry.id) : { parent: supervisorOf(child.identity) },
            parent: parent === undefined ? absent(entry.parent) : { archived: parent.archivedAt !== undefined },
        },
        now,
    );
    if (fate.kind === "drop") {
        ledgerOf(services).forget(entry.id);
        services.logger.info({ child: entry.id, parent: entry.parent, why: fate.why }, "subagents: a spawned child on file, struck off at boot");
        return;
    }
    if (fate.kind === "keep") {
        services.logger.warn(
            { child: entry.id, parent: entry.parent, why: fate.why },
            "subagents: a spawned child left on file unrestored, for the build that reads its conversations again",
        );
        return;
    }
    const kid = restoredRecord(entry);
    bindChildFile(services, entry.id, entry.parent, kid);
    services.conversations.holdings(CHILDREN).hold(entry.parent, entry.id, kid, entry.id);
    restoreSpawnedChild(rosterHandle(services, entry.parent), restoredRow(entry.id, entry));
    // The parent's lifetime budget counts what it already spent; nothing of it runs until a turn is adopted.
    const seats = services.conversations.holdings(SEATS);
    const reserved = entry.startHold?.kind === "lane" ? 1 : 0;
    const before = seats.get(entry.parent) ?? { live: 0, total: 0 };
    seats.hold(entry.parent, entry.parent, { live: before.live + reserved, total: before.total + entry.turns + reserved });
};

// Every child on file, held starts in the order they were accepted in.
const childrenOnFile = async (services: Pick<Services, "config" | "logger">): Promise<readonly (SpawnedChild & { readonly id: string })[]> =>
    (await ledgerOf(services).list()).toSorted((left, right) => (left.startHold?.order ?? 0) - (right.startHold?.order ?? 0));

/**
 * At boot, before any interrupted turn resumes: brings back every child a parent still supervises, its record and its
 * roster row, and strikes off the rest. Never throws for one child.
 */
export const spawnedChildrenInFlight = defineInFlight({
    name: "spawned children",
    read: childrenOnFile,
    recover: async (services: Services, left) => {
        const now = Date.now();
        for (const entry of left) {
            try {
                restoreOne(services, entry, now);
            } catch (error) {
                services.logger.warn({ err: error, child: entry.id }, "subagents: a spawned child could not be read back, its parent cannot reach it after this restart");
            }
        }
    },
});

// A child whose turn did not come back, settled as failed and told to its parent.
const staysStopped = async (services: Services, childId: string, parent: string, kid: ChildRecord, error: string, tell: TellEnding): Promise<void> => {
    settleChild(services.conversations, childId, { status: "failed", report: kid.report ?? "", error });
    keepChild(services, childId);
    await tell(parent, { child: childId, words: stoppedWords({ child: childId, title: taskLine(kid.spec) }, error), of: kid.startedAt });
};

// One child a restart cut: its resumed turn is followed; one whose re-run the sandbox still has booked is paused, on the
// same watch its turn's ending would have put it on, so the pause ends as failed if the re-run never comes; the rest stay
// stopped, said on their rows and to their parent. A held start is left for the second pass below.
const settleCutChild = async (services: Services, childId: string, tell: TellEnding): Promise<void> => {
    const kid = services.conversations.holdings(CHILDREN).get(childId);
    const parent = parentOf(services.conversations, childId);
    if (kid === undefined || parent === undefined || kid.turn !== undefined || kid.startHold !== undefined) {
        return;
    }
    const run = liveRunOf(services.conversations, childId);
    if (run !== undefined) {
        followAdopted(services, childId, parent, kid, run);
        return;
    }
    const wall = pausedOn(services.conversations, childId);
    const failure = wall ?? RESTARTED;
    const held = services.conversations.state(childId)?.resume.held;
    if (held !== undefined && !held.fired) {
        // Put back at boot, the hold has not been read yet: its reopen is the refusal's own word (limit-booking.ts heldReopen).
        pauseChild(services, childId, parent, kid, failure, `${failure} ${bookedRerunWords({ at: heldReopen(held) }, childId)}`);
        return;
    }
    // Its brief never reached a model and nothing of it is booked: it spent nothing, so it goes again by itself, from its
    // task, rather than waiting for its parent to send it one (a child waiting for room when the restart came). Never one
    // a stop had landed on, which the boot filed as stopped (recovery/stopped-turns.ts).
    if (wall === undefined && kid.briefRead !== true && services.agents.entry(childId)?.ending.kind !== "stopped") {
        await startAgain(services, childId, parent, kid, tell);
        return;
    }
    await staysStopped(services, childId, parent, kid, wall === undefined ? RESTART_CUT : restartCutPause(wall), tell);
};

// A child a restart cut before any model read its brief, started again on it; one that cannot start stays stopped.
const startAgain = async (services: Services, childId: string, parent: string, kid: ChildRecord, tell: TellEnding): Promise<void> => {
    const started = await startUnread(services, childId, parent, kid).catch((error: Error) => ({ ok: false as const, message: errorMessage(error) }));
    if (started.ok) {
        void sayToParent(services, parent, restartedWords({ child: childId, title: taskLine(kid.spec) }));
        return;
    }
    await staysStopped(services, childId, parent, kid, `${RESTART_CUT} ${started.message}`, tell);
};

/**
 * Once the turns a restart cut are running again: every child whose file says its turn was under way, paused or waiting
 * to start when the restart came (settleCutChild above), then each held start re-armed. A parent hears which of its
 * children did not carry on in one message, then of the held starts that could not be re-armed in another. One at rest is
 * woken for it only where this boot resumes work, since its turn spends allowance too; one at work hears it either way.
 * Never throws for one child.
 */
export const cutChildrenInFlight = defineInFlight({
    name: "children a restart cut",
    claim: "roots",
    read: async (services: Pick<Services, "config" | "logger">) => (await childrenOnFile(services)).filter((entry) => entry.state !== "settled"),
    recover: async (services: Services, left, resume) => settleRestoredChildren(services, left.map((entry) => entry.id), resume.resume),
});

const settleRestoredChildren = async (services: Services, cut: readonly string[], wakes: boolean): Promise<void> => {
    const cutEndings = gatheredEndings(services, wakes);
    // Side by side, each up to its first wait in the order given: every resumed turn is adopted before any other child's
    // start is let in.
    await Promise.all(
        cut.map((childId) =>
            settleCutChild(services, childId, cutEndings.tell).catch((error: Error) => {
                services.logger.warn({ err: error, child: childId }, "subagents: a child a restart cut could not be settled");
            }),
        ),
    );
    // Before the held starts below, each of which can take seconds to be let in: these children read as ended on file
    // already, so a daemon going down before their parent is told would leave it untold.
    await cutEndings.said();
    const startEndings = gatheredEndings(services, wakes);
    // Adopt every resumed turn before releasing waits, so neither a parent's nor a provider's cap is undercounted.
    for (const childId of cut) {
        const kid = services.conversations.holdings(CHILDREN).get(childId);
        if (kid?.startHold === undefined) {
            continue;
        }
        try {
            await resumeHeldChild(services, childId, kid, startEndings.tell);
        } catch (error) {
            services.logger.warn({ err: error, child: childId }, "subagents: a held child could not be re-armed after restart");
        }
    }
    await startEndings.said();
};
