import { matchOf, type MatchSnippet, quoteOf, type Speaker } from "@intentic/sandbox-contract/schemas/agent-search";
import { computed, type ComputedRef, type Ref } from "vue";
import { heldDrafts } from "../../../models/conversations/drafts/composerDrafts";
import { useChat } from "../../../models/conversations/run/useChat";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { askedWords, type ChatMessage } from "../../../models/conversations/transcript/transcript";

// WHAT THIS BROWSER KNOWS WAS SAID, matchable without asking the daemon: the open conversations' transcripts and every
// unsent draft. A transcript is read once per message, not once per search: the board asks again on every letter and on
// every frame of a turn that streams under a query, and a day's open chats are megabytes of text.

// A match snippet as the board shows it: the wire shape, or a match from a conversation's unsent draft.
export type BoardSnippet = MatchSnippet & { readonly draft?: true };

export interface LocalDraft {
    readonly text: string;
    readonly box?: string | undefined;
}

// One message as it is searched: the text on one line, and whose it is.
interface SpokenLine {
    readonly text: string;
    readonly speaker: Speaker;
}

const collapse = (text: string): string => text.replace(/\s+/gu, ` `).trim();

const spokenIn = (message: ChatMessage): SpokenLine | undefined => {
    const asked = askedWords(message);
    if (asked === undefined && message.role !== `assistant`) {
        return undefined;
    }
    return { text: collapse(asked ?? message.text), speaker: asked === undefined ? `agent` : `user` };
};

// Each message's line, kept with the text it was read from, since a reply still being written grows.
const read = new WeakMap<ChatMessage, { readonly from: string; readonly line: SpokenLine | undefined }>();
const lineOf = (message: ChatMessage): SpokenLine | undefined => {
    const held = read.get(message);
    if (held?.from === message.text) {
        return held.line;
    }
    const line = spokenIn(message);
    read.set(message, { from: message.text, line });
    return line;
};
const linesOf = (conversation: Conversation): readonly SpokenLine[] =>
    conversation.transcript.messages.value.flatMap((message) => lineOf(message) ?? []);

type How = (line: SpokenLine) => ReturnType<typeof matchOf>;

// The user's own words win when both sides match, as the daemon's index does it: a query is typed from memory of one's
// own phrasing. Counted with the rest, so a card tells a conversation about the words from one that names them once. Lines
// with the words apart answer only where none has them together.
const snippetFor = (lines: readonly SpokenLine[], how: How, needle: string, caseSensitive: boolean): MatchSnippet | undefined => {
    const { together, apart = [] } = Object.groupBy(lines, (spoken) => how(spoken) ?? `none`);
    const hits = together ?? apart;
    const quoted = hits.find((spoken) => spoken.speaker === `user`) ?? hits[0];
    return quoted === undefined
        ? undefined
        : {
              text: quoteOf(quoted.text, needle, caseSensitive),
              speaker: quoted.speaker,
              messages: hits.length,
              ...(together === undefined ? { apart: true as const } : {}),
          };
};

/** Whether two answers for one card say the same thing, so the first object can keep standing for both. */
export const sameSnippet = (left: BoardSnippet | undefined, right: BoardSnippet | undefined): boolean =>
    left === right ||
    (left !== undefined &&
        right !== undefined &&
        left.text === right.text &&
        left.speaker === right.speaker &&
        left.draft === right.draft &&
        left.messages === right.messages &&
        left.apart === right.apart);

export interface SaidHere {
    /** What each open conversation said of the words, by its id: the same map for as long as none of it changed. */
    readonly said: ComputedRef<ReadonlyMap<string, MatchSnippet>>;
    /** Every unsent draft with words in it, by its conversation's id: open composers and closed draft cards alike. */
    readonly drafts: ComputedRef<ReadonlyMap<string, LocalDraft>>;
}

/** Read only while a query is on (`active`): an empty field costs nothing, and neither does typing in a chat beside it. */
export const useSaidHere = (needle: Readonly<Ref<string>>, matchCase: Readonly<Ref<boolean>>, active: Readonly<Ref<boolean>>): SaidHere => {
    // How each line answers these words, asked once for as long as they stand.
    const how = computed((): How => {
        const term = needle.value;
        const caseSensitive = matchCase.value;
        const known = new WeakMap<SpokenLine, ReturnType<typeof matchOf> | `none`>();
        return (line) => {
            const held = known.get(line) ?? matchOf(line.text, term, caseSensitive) ?? `none`;
            known.set(line, held);
            return held === `none` ? undefined : held;
        };
    });
    const said = computed<ReadonlyMap<string, MatchSnippet>>((was) => {
        const found = new Map<string, MatchSnippet>();
        if (active.value) {
            for (const conversation of useChat().conversations.value) {
                const snippet = snippetFor(linesOf(conversation), how.value, needle.value, matchCase.value);
                if (snippet !== undefined) {
                    found.set(conversation.conversationId, snippet);
                }
            }
        }
        return was?.size === found.size && [...found].every(([id, snippet]) => sameSnippet(was.get(id), snippet)) ? was : found;
    });
    const drafts = computed<ReadonlyMap<string, LocalDraft>>(
        () =>
            new Map(
                (active.value ? heldDrafts.value : []).flatMap((draft) => {
                    const text = collapse(draft.text);
                    return text === `` ? [] : [[draft.conversationId, { text, box: draft.box }] as const];
                }),
            ),
    );
    return { said, drafts };
};
