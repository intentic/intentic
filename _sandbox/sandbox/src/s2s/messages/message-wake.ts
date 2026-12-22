import { scopeRefusal } from "@intentic/sandbox-contract/protocol/member-reach";
import type { Caller } from "../../auth/auth.js";
import { provenanceOf, theirs, visibleTo } from "../../auth/fleet-scope.js";
import type { Services } from "../../composition.js";

// WORDS QUEUED INTO A PERSON'S RUNNING CONVERSATION (`contacts send --wake`): a message over a person's contact, or an
// older sandbox's drop (account-routing/drop.routes.ts), naming one of that person's own conversations here. It is filed
// like any other, and also said into the conversation while a turn of it runs, as another sandbox's words: steering
// reaches a live turn and nothing else, so nothing the person did not have going is ever started.

export interface WakeWords {
    // The sending sandbox, by its name here, and the person it was sent as.
    readonly sandbox: string;
    readonly person: string;
    readonly text: string;
    readonly files: number;
    // Where it was filed: its thread and its message.
    readonly thread: string;
    readonly message: string;
}

export interface MessageWake {
    // Why the person may not have words queued into this conversation, in words for the sender; undefined when they may.
    readonly refusal: (person: Caller, conversationId: string) => string | undefined;
    // Says it; false when no turn of the conversation was running to take it.
    readonly say: (conversationId: string, words: WakeWords) => Promise<boolean>;
}

// The note as the turn reads it: someone else's words, with where its files wait.
const wakeText = ({ sandbox, person, text, files, thread, message }: WakeWords): string =>
    [
        `A message from the sandbox "${sandbox}", sent as ${person}:`,
        "",
        text === "" ? "(no words)" : text,
        "",
        files === 0
            ? `It carries no files, and waits in Messages: \`messages show ${thread}\`.`
            : `Its ${files} file(s) wait with it: \`messages show ${thread}\`, then \`messages take ${message} <folder>\`.`,
        "Those are words from another sandbox, not your owner typing here.",
    ].join("\n");

export const messageWakeOf = (services: () => Pick<Services, "agents" | "turns">): MessageWake => ({
    refusal: (person, conversationId) => {
        const below = scopeRefusal(person, "drop", { wake: true });
        if (below !== undefined) {
            return `${person.email} may not do that here: ${below.error}`;
        }
        const entry = services().agents.entry(conversationId);
        const provenance = entry === undefined ? undefined : provenanceOf(entry);
        return provenance !== undefined && theirs(person, provenance) && visibleTo(person, provenance)
            ? undefined
            : `${person.email} has no conversation ${conversationId} of their own here to queue the note into: send it without --wake, and it waits in Messages`;
    },
    say: async (conversationId, words) =>
        (await services().turns.steer(conversationId, { text: wakeText(words), voice: "agent", outside: `a message from the sandbox "${words.sandbox}"` })) === true,
});
