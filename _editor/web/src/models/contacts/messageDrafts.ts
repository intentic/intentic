import { type S2sThreadMessage, S2sThreadMessageSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { SendSource } from "@intentic/sandbox-contract/schemas/sends";
import { shallowReactive } from "vue";
import { z } from "zod";
import { messageDraftsKey, removeStoredValue, storedJson, storeJson } from "../../app/storage/browserStorage";

// WHAT IS WRITTEN TO A CONTACT AND NOT SENT, one per contact: its words, the subject of a topic it would start, the
// message it answers and the files picked for it. Looking at another conversation and coming back finds it where it was,
// and so does a reload (2026-12-25): until then a message half written to a contact went with the page, where one written
// to an agent never does. The files alone still go with the page, being the browser's to hand over again. The contact list
// says which contacts have one (ContactList).

/** The message being answered, as far as its quote, its thread and the chat that sent it need it. */
export type AnsweredMessage = Pick<S2sThreadMessage, `id` | `thread` | `direction` | `text` | `attachments` | `fromChat`>;

/** A file for a message that is somewhere the sandbox reads it from: a connected computer. Nothing of it passes through here. */
export interface FileElsewhere {
    readonly name: string;
    readonly size: number;
    readonly source: SendSource;
}
export type DraftFile = File | FileElsewhere;

export interface MessageDraft {
    readonly text: string;
    readonly subject: string;
    readonly files: readonly DraftFile[];
    /** The message it answers, whose thread it goes into whatever the conversation's latest is. */
    readonly answers?: AnsweredMessage | undefined;
    /** The chat over there it is for, picked by name; none sends it to the one it answers. */
    readonly chat?: string | undefined;
}

/** Whose draft it is: a contact's, in the sandbox its conversation is with. */
export interface DraftPlace {
    readonly sandbox: string;
    readonly contact: string;
}

const StoredSchema = z.record(
    z.string(),
    z
        .object({
            text: z.string(),
            subject: z.string(),
            answers: S2sThreadMessageSchema.pick({ id: true, thread: true, direction: true, text: true, attachments: true, fromChat: true }).optional().catch(undefined),
            chat: z.string().optional().catch(undefined),
        })
        .optional()
        .catch(undefined),
);
type Stored = z.infer<typeof StoredSchema>;

const NO_FILES: readonly DraftFile[] = [];
// Far past the one line a quote of the message shows.
const QUOTED_CHARS = 240;

const nameOf = ({ sandbox, contact }: DraftPlace): string => `${sandbox}/${contact}`;

// This page's drafts by name; undefined for one emptied here, so storage is not asked for it again.
// unsent words per contact, outliving the composer that holds them and emptied by the send that took them
const held = shallowReactive(new Map<string, MessageDraft | undefined>());
// each sandbox's stored drafts as this page first found them, parsed once
const found = new Map<string, Stored>();

const stored = (sandbox: string): Stored => storedJson(messageDraftsKey(sandbox), StoredSchema) ?? {};
const foundIn = (sandbox: string): Stored => {
    const known = found.get(sandbox) ?? stored(sandbox);
    found.set(sandbox, known);
    return known;
};

const holdsNothing = (draft: MessageDraft): boolean =>
    draft.text === `` && draft.subject === `` && draft.files.length === 0 && draft.answers === undefined && draft.chat === undefined;

/** The unsent message to a contact, or undefined for none. */
export const messageDraft = (place: DraftPlace): MessageDraft | undefined => {
    const name = nameOf(place);
    // Read first either way, so a computed that found none here hears the first word written.
    const here = held.get(name);
    if (here !== undefined || held.has(name)) {
        return here;
    }
    const kept = foundIn(place.sandbox)[place.contact];
    return kept === undefined ? undefined : { ...kept, files: NO_FILES };
};

// What a reload may bring back of a draft: all but its files, and undefined where that is nothing.
const storable = ({ text, subject, answers, chat }: MessageDraft): Stored[string] =>
    holdsNothing({ text, subject, answers, chat, files: NO_FILES })
        ? undefined
        : {
              text,
              subject,
              ...(chat === undefined ? {} : { chat }),
              ...(answers === undefined
                  ? {}
                  : {
                        answers: {
                            id: answers.id,
                            thread: answers.thread,
                            direction: answers.direction,
                            text: answers.text.slice(0, QUOTED_CHARS),
                            attachments: answers.attachments,
                            ...(answers.fromChat === undefined ? {} : { fromChat: answers.fromChat }),
                        },
                    }),
          };

/** Keeps what is being written to a contact; one holding nothing, or undefined, lets it go. */
export const keepMessageDraft = (place: DraftPlace, draft: MessageDraft | undefined): void => {
    const kept = draft === undefined || holdsNothing(draft) ? undefined : draft;
    held.set(nameOf(place), kept);
    // Over what storage holds now rather than what this page first found, since another window writes there too.
    const next = { ...stored(place.sandbox), [place.contact]: kept === undefined ? undefined : storable(kept) };
    if (Object.values(next).every((each) => each === undefined)) {
        removeStoredValue(messageDraftsKey(place.sandbox));
    } else {
        storeJson(messageDraftsKey(place.sandbox), next);
    }
};

/** What a contact's row says of its draft, in one line: its words, else its subject, else its files. Undefined for none worth a line. */
export const draftLine = (draft: MessageDraft | undefined): string | undefined =>
    [draft?.text ?? ``, draft?.subject ?? ``, (draft?.files ?? []).map((file) => file.name).join(`, `)]
        .map((words) => words.replace(/\s+/gu, ` `).trim())
        .find((words) => words !== ``);
