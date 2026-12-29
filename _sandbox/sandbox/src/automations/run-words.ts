import { errorMessage } from "@intentic/base/errors";
import { oneLine } from "@intentic/base/one-line";
import { plainWords } from "@intentic/base/plain-words";
import { automationOf } from "@intentic/sandbox-contract/models/agent-stack";
import type { Services } from "../composition.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import type { DomainEventMap } from "../seams/domain-events.js";

/* WHAT A RUN CAME TO, IN ITS OWN AGENT'S WORDS (2026-12-29). A run's record said how it ended and nothing of what it did,
   so the Automations page showed a column of "ran" beside the script's printout, and the one line anybody opened a row
   for ("followed 2 accounts, nothing to answer") was two presses away in each conversation. Every agent already closes
   on that line: the run keeps the opening of its last message, and nobody asks an agent for a summary. */

// Two or three lines of the page: past that the reader wants the conversation, which is a press away.
const RUN_WORDS_MAX = 320;

const FENCE = /```[\s\S]*?(?:```|$)/gu;
const HEADING = /^\s{0,3}#{1,6}\s.*$/gmu;
// A list's items after its first, which one line sets apart itself once their markers are gone.
const NEXT_ITEM = /(?<!:\s*)\n\s*(?:[-*+]|\d+[.)])\s+/gu;
// A line that closes a sentence, whatever quote, bracket or emphasis closes around it.
const SENTENCE_END = /[.!?…]["'”’)\]*_`]*\s*$/u;

/**
 * The opening of a closing message as plain words: its first paragraph under any heading, only as far as its first line
 * that ends a sentence, since what follows on lines of its own is a listing; with the paragraph a colon leads into.
 * Undefined for a message with no words of its own.
 */
export const runWords = (closing: string): string | undefined => {
    const blocks = closing
        .replaceAll(FENCE, "\n\n")
        .replaceAll(HEADING, "\n")
        .split(/\n\s*\n/u)
        .map((block) => block.trim())
        .filter((block) => plainWords(block) !== "");
    const first = blocks[0];
    if (first === undefined) {
        return undefined;
    }
    const opening = first.endsWith(":") && blocks[1] !== undefined ? `${first}\n${blocks[1]}` : first;
    const lines = opening.split("\n");
    const end = lines.findIndex((line) => SENTENCE_END.test(line));
    const told = (end === -1 ? lines : lines.slice(0, end + 1)).join("\n");
    return oneLine(plainWords(told.replaceAll(NEXT_ITEM, "; ")), RUN_WORDS_MAX);
};

// The automation whose one run this conversation is. Not a thread's (a channel, a Visitor chat): each message there is a
// run of its own on the one conversation, and records its own words as it ends.
const soleRunOf = (entry: Pick<PersistedAgent, "id" | "identity">): string | undefined =>
    entry.identity.origin?.channelId === undefined ? automationOf({ id: entry.id, origin: entry.identity.origin }) : undefined;

type Settled = Pick<DomainEventMap["run.settled"], "conversationId" | "closing" | "failure" | "stopped" | "said" | "worked">;

/**
 * A later turn of a wake's conversation, told to its run: the sandbox carried a refused one on, or a subagent it left
 * working came back. What a person asked for there afterwards is their conversation with it, not what the run came to. The
 * wake's own first turn finds no run yet, and is recorded with its words by the fire itself (fire/run-fire.ts).
 */
export const keepRunWords = async (services: Pick<Services, "agents" | "automations">, settled: Settled): Promise<void> => {
    const entry = settled.failure === undefined && settled.stopped !== true && settled.said === undefined ? services.agents.entry(settled.conversationId) : undefined;
    const automationId = entry === undefined ? undefined : soleRunOf(entry);
    const said = automationId === undefined ? undefined : runWords(settled.closing);
    if (automationId !== undefined && said !== undefined) {
        await services.automations.recordWords(automationId, settled.conversationId, said, { worked: settled.worked === true });
    }
};

/**
 * The words of runs that ended without them: one from before they were kept, or whose daemon stopped before it wrote them.
 * One pass behind boot, reading only the last message of each conversation still on record that nobody wrote to since.
 */
export const catchUpRunWords = async (services: Pick<Services, "agents" | "automations" | "transcripts" | "logger">): Promise<void> => {
    for (const { id, runs } of await services.automations.list()) {
        for (const { conversationId, outcome, said } of runs) {
            const entry = outcome === "completed" && said === undefined && conversationId !== undefined ? services.agents.entry(conversationId) : undefined;
            if (entry === undefined || entry.typed !== undefined || soleRunOf(entry) !== id) {
                continue;
            }
            const last = await services.transcripts.lastSaid(entry).catch((error: unknown) => {
                services.logger.warn({ conversationId, reason: errorMessage(error) }, "automations: a past run's last message was not read");
                return undefined;
            });
            const words = runWords(last ?? "");
            if (words !== undefined) {
                await services.automations.recordWords(id, entry.id, words, { worked: true });
            }
        }
    }
};
