import type { ResultsBeside } from "@intentic/sandbox-contract/schemas/results";
import type { Services } from "../composition.js";
import { rootConversationOf } from "../conversations/people/root-conversation.js";
import { readNoteLedger } from "../notes/note-uses.js";
import { readResultLedger } from "./result-ledger.js";
import { resultsBeside } from "./result-tally.js";

/** How the conversations that opened a note turned out, beside all of them, by the note's path. A subagent's opening counts
 *  for the conversation it worked for. */
export const noteResults = async ({ agents, config }: Pick<Services, "agents" | "config">): Promise<(path: string) => ResultsBeside | undefined> => {
    const [notes, ledger] = await Promise.all([readNoteLedger(config.historyRoot), readResultLedger(config.historyRoot)]);
    const entryOf = (id: string) => agents.entry(id);
    return (path) => {
        const openers = new Set(Object.keys(notes.notes[path]?.opens ?? {}).map((id) => rootConversationOf(entryOf(id), entryOf) ?? id));
        return resultsBeside(ledger, (id) => openers.has(id));
    };
};
