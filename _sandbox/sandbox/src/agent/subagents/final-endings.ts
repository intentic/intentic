import { createHash } from "node:crypto";
import { stoppedChildrenWords } from "@intentic/sandbox-contract/events/child-news";
import type { Services } from "../../composition.js";
import { haltOf } from "../../conversations/actor/conversation-halt.js";
import { wakeParent } from "../../conversations/land/child-lands.js";
import { familyEnded } from "./family/family-cancel.js";
import { subagentEndingReported, subagentEndingReporter } from "./subagents.js";
import { childReportId, noteQueuedReport } from "./waiting/queued-reports.js";

/* AN ENDING NO RUN OF THE CHILD'S REPORTS REACHES ITS PARENT LIKE A REPORT DOES. A settled turn is told by its report
   (child-report.ts). Four endings settle with none: a refused child its fallbacks could not take either, whose report
   was held back for the move; a pause whose promised re-run was given up; a start refused as its wait ended; a turn a
   restart cut and nothing resumed. They were said only into a live turn, so a parent at rest, waiting to be told, was
   never told, and where that child was its last the work stopped there with nobody hearing of it (2026-12-29). Each now
   wakes the parent as a report does, once: under an id of that ending's own, and filed as handed over. */

/** One such ending, by the child it is of and in its parent's words. */
export interface FinalEnding {
    readonly child: string;
    readonly words: string;
    // Which of the child's endings it is, the same whenever it is said: the instant the turn it ends began, or `start` for a
    // start that never ran, which a child has one of.
    readonly of: number | "start";
}

/** How one ending goes to its parent: at once (finalEndings below), or with the others a restart left (child-restore.ts). */
export type TellEnding = (parent: string, ending: FinalEnding) => Promise<void>;

type TellServices = Pick<Services, "agents" | "conversations" | "turns" | "logger">;

// Several endings said together: the same endings make the same id, in whatever order they came. Hashed, since an id is
// at most 128 characters and a restart can cut any number of children.
const togetherId = (endings: readonly FinalEnding[]): string =>
    `child-endings-${createHash("sha256").update(endings.map(({ child, of }) => childReportId(child, of)).toSorted().join("\n")).digest("hex")}`;

/**
 * Says how these children of one parent ended, as one message. Left out: an ending a wait of the parent's already took or
 * a script run reads instead (both count as handed over), and a child a cancel stopped, the owner's or an agent's. Nothing
 * at all for a parent that is archived or gone, or whose own family was just ended (family-cancel.ts). `wakes: false`
 * leaves a parent at rest at rest. Never throws.
 */
const tellEndings = async (services: TellServices, parent: string, endings: readonly FinalEnding[], wakes = true): Promise<void> => {
    const { conversations } = services;
    const due = endings.filter(({ child }) => !subagentEndingReported(conversations, child) && haltOf(conversations, child) === undefined);
    const [first] = due;
    if (first === undefined || familyEnded(conversations, parent, Date.now()) || (!wakes && !conversations.running(parent))) {
        return;
    }
    const alone = due.length === 1;
    const messageId = alone ? childReportId(first.child, first.of) : togetherId(due);
    // Taken before anything is awaited: the records these endings are of (subagents.ts subagentEndingReporter).
    const reported = due.map(({ child }) => subagentEndingReporter(conversations, child));
    const went = await wakeParent(services, parent, alone ? first.words : stoppedChildrenWords(due.map(({ words }) => words)), { messageId });
    if (went === "said") {
        for (const report of reported) {
            report();
        }
    } else if (went === "queued") {
        // Not read yet: a wait meanwhile may still hand it over, and then takes the copy back out (queued-reports.ts).
        for (const { child } of due) {
            noteQueuedReport(conversations, child, { parent, messageId });
        }
    }
};

/** Each ending said as it comes, `wakes` as above. */
export const finalEndings =
    (services: TellServices, wakes = true): TellEnding =>
    (parent, ending) =>
        tellEndings(services, parent, [ending], wakes);

/**
 * The endings a boot finds, kept until it has found them all: several children of one parent are one message to it, not a
 * turn each. One that comes after `said` (a start put back in line, refused later) goes by itself, under the same `wakes`.
 */
export const gatheredEndings = (services: TellServices, wakes: boolean): { readonly tell: TellEnding; readonly said: () => Promise<void> } => {
    let found: Map<string, FinalEnding[]> | undefined = new Map();
    const late = finalEndings(services, wakes);
    return {
        tell: async (parent, ending) => {
            if (found === undefined) {
                await late(parent, ending);
                return;
            }
            found.set(parent, [...(found.get(parent) ?? []), ending]);
        },
        said: async () => {
            const all = [...(found ?? [])];
            found = undefined;
            await Promise.all(all.map(([parent, endings]) => tellEndings(services, parent, endings, wakes)));
        },
    };
};
