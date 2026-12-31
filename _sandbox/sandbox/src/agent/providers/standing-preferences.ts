import type { TranscriptRow, TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { Services } from "../../composition.js";
import { preferencesIn } from "../../sessions/topic.js";
import type { AgentExecutionContext } from "../../workload/agent-execution.js";
import { askOfRecord } from "./limit-handoff.js";

// WHAT A NEW TOPIC KEEPS OF THE ONE BEFORE IT (conversations/long-lived/session-rollover.ts `topic`): what the person said that holds whatever they
// are working on, read out of the topic they are leaving by the model set for hand-off summaries. Read topic by topic,
// each from the one before it and what that one was itself opened with, so none is ever read twice.

export const PREFERENCES_NOTE_TITLE = "Standing preferences from earlier in this conversation";

const PREFERENCES_INSTRUCTIONS = `A person keeps one long-running chat with an AI agent and is now moving on to a different topic in it. The next session will know nothing of the conversation below except what you write.

List what the person said there that holds whatever the topic is: how they like to work and to be answered, rules they set for every task, and corrections meant for next time too. Use their own words where the wording matters. Where the preferences already standing are given, keep each one unless the person took it back or changed it.

Leave out everything about the topics themselves: requests, decisions, files, findings, open work, and instructions meant for one task only. List only what the person said, never what you infer about them.

Output only the list, one per line. If there is nothing to list, output exactly NONE.`;

const PREFERENCES_ANSWER = {
    what: "the person's standing preferences",
    read: (reply: string): string => reply.trim(),
    unusable: (value: string): string | undefined => (value === "" ? "nothing was written" : undefined),
};
const NOTHING = /^["'`*]*none["'`*.]*$/iu;

const noteOf = (text: string): TurnNote => ({ title: PREFERENCES_NOTE_TITLE, text, carries: "preferences" });

// Only what was said: what tools returned holds nobody's preferences, and is most of a conversation's size.
const spoken = (rows: readonly TranscriptRow[]): TranscriptRow[] => rows.map(({ tools: _tools, ...row }) => row);

/**
 * The note a new topic opens with, and the model that wrote it. Without one set, or where it wrote nothing usable, the
 * preferences the topic being left (`rows`) was itself opened with go on as they stand; undefined where there are none.
 */
export const standingPreferences = async (
    services: Services,
    execution: AgentExecutionContext,
    params: { readonly conversationId: string; readonly rows: readonly TranscriptRow[]; readonly written: boolean; readonly signal: AbortSignal | undefined },
): Promise<{ readonly note?: TurnNote; readonly model?: string }> => {
    const { rows, conversationId } = params;
    const standing = preferencesIn(rows);
    const held = standing === undefined ? {} : { note: standing };
    if (!params.written || rows.length === 0) {
        return held;
    }
    const instructions = standing === undefined ? PREFERENCES_INSTRUCTIONS : `${PREFERENCES_INSTRUCTIONS}\n\n<standing>\n${standing.text}\n</standing>`;
    try {
        const { value, choice } = await askOfRecord(services, execution, { conversationId, rows: spoken(rows), instructions, answer: PREFERENCES_ANSWER, signal: params.signal });
        return NOTHING.test(value) ? {} : { note: noteOf(value), model: choice.model };
    } catch (error) {
        services.logger.warn({ err: error, conversationId }, "new topic: the standing preferences could not be read, going on with the ones held");
        return held;
    }
};
