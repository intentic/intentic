import type { RunSettled } from "@intentic/extension-api";
import { isCiFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { CI_OWNER_STEP_MARK, CI_PUSHED_MARK, type CiOwnerStep } from "@intentic/sandbox-contract/schemas/ci";
import type { Repair } from "./repair.js";

/* WHAT A CI FIX AGENT'S CLOSING LINE SAYS: a step outside the repository, or (below) the commit it pushed itself.

   A STEP OUTSIDE THE REPOSITORY, the one ending of a CI fix that no commit is. A release publish refused for a field
   missing in a store's dashboard (v1.353.0, v1.401.0, v1.413.0) is fixed by a person in that dashboard and a re-run;
   asked to "fix it and commit", three agents each committed a docs line, the board read the landed docs as the fix,
   and the step itself sat in a transcript nobody was pointed at. The fix prompt (ci-fix.ts) asks an agent to open its
   final message with `Owner step: …` instead; this extension keeps that line per agent, heard as each of its fix agents'
   runs ends (`api.events.onRunSettled`), and the board shows it on the run. */

// Long enough for "where, what to paste, then re-run"; a paragraph past it is the transcript's.
const STEP_MAX = 600;

// Leading markdown an agent wraps a line in: emphasis, a list bullet, a quote.
const DECORATION = /^[\s>*_#-]*/;

/** The step a closing message names, or undefined when it names none: the line opening with the mark (any case,
 *  markdown around it allowed) and the lines after it up to the paragraph's end. */
export const ownerStepOf = (closing: string): string | undefined => {
    const lines = closing.split("\n");
    const mark = CI_OWNER_STEP_MARK.toLowerCase();
    const index = lines.findIndex((line) => line.replace(DECORATION, "").toLowerCase().startsWith(mark));
    if (index === -1) {
        return undefined;
    }
    const first = (lines[index] ?? "").replace(DECORATION, "").slice(CI_OWNER_STEP_MARK.length);
    const rest = lines.slice(index + 1);
    const end = rest.findIndex((line) => line.trim() === "");
    const paragraph = [first, ...(end === -1 ? rest : rest.slice(0, end))]
        .map((line) => line.replace(/\*\*/g, "").trim())
        .filter((line) => line !== "")
        .join(" ");
    if (paragraph === "") {
        return undefined;
    }
    return paragraph.length <= STEP_MAX ? paragraph : `${paragraph.slice(0, STEP_MAX - 1)}…`;
};

/** A CI fix agent's turn ended: keep the step it ended on, or let go of an earlier one when this turn names none. A turn
 *  stopped mid-way has not said its last word yet. (The event stream does not say a failed turn will run again by
 *  itself, which the daemon's own reading skipped; its re-run says its last word again.) */
export const ownerStepSettled = async (repair: Pick<Repair, "store">, settled: Pick<RunSettled, "conversationId" | "closing" | "outcome">): Promise<void> => {
    if (settled.outcome === "stopped" || !isCiFixConversationId(settled.conversationId)) {
        return;
    }
    const step = ownerStepOf(settled.closing);
    await repair.store.ownerStep(settled.conversationId, step === undefined ? undefined : { step, at: Date.now() });
};

/** Every step kept, as the board's runs read serves it. */
export const ownerSteps = async (repair: Pick<Repair, "store">): Promise<CiOwnerStep[]> =>
    Object.entries(await repair.store.ownerSteps()).map(([conversationId, kept]) => ({ conversationId, ...kept }));

/* A FIX MAIN'S AGENT PUSHED ITSELF (2026-12-04, the `pushFixes` setting). Its branch then holds nothing to land, so its
   card alone cannot tell a pushed fix from a turn that changed nothing; the fix prompt (ci-fix.ts) asks it to end its
   turn on `Pushed: <sha>`, and the backend keeps that commit on main's failure for the board, which says the run that
   commit sets off measures it. */

// A commit as git abbreviates or spells it whole, backticks allowed around it.
const SHA = /^[`'"]*([0-9a-f]{7,40})\b/i;

/** The commit a closing message says was pushed, or undefined when it names none: the last line opening with the mark
 *  (any case, markdown around it allowed) whose first word is a commit. */
export const pushedShaOf = (closing: string): string | undefined => {
    const mark = CI_PUSHED_MARK.toLowerCase();
    let found: string | undefined;
    for (const raw of closing.split("\n")) {
        const line = raw.replace(DECORATION, "").replace(/\*\*/g, "");
        if (!line.toLowerCase().startsWith(mark)) {
            continue;
        }
        const sha = SHA.exec(line.slice(CI_PUSHED_MARK.length).trim())?.[1];
        if (sha !== undefined) {
            found = sha.toLowerCase();
        }
    }
    return found;
};
