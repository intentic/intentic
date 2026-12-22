import { S2S_MESSAGE_BYTES_MAX, S2S_MESSAGE_FILES_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import type { S2sAttachment, S2sMessageSendOutcome, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { formatBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { computed, getCurrentScope, type MaybeRefOrGetter, onScopeDispose, shallowReactive, toValue } from "vue";
import { type MessagesApi, type S2sMessageSendInput, useMessagesApi } from "../../../models/messages/messagesApi";
import { threadsChanged } from "../../../models/messages/useMessages";
import { type Operation, startOperation, useOperation } from "../../../workbench/operations/operations";

// ONE MESSAGE BEING WRITTEN: its words, an optional subject (a new thread's only; a reply keeps its thread's), and the
// files picked for it, held to the drops' limits before anything is sent (S2S_MESSAGE_FILES_MAX files, S2S_MESSAGE_BYTES_MAX
// in all). Sending files it in the outbox and answers at once: queued, refused in words, or held for a person's yes
// (an agent's send under the guard; a person's own never is, but the answer is read as the contract allows).
//
// THE SEND IS NOT THE COMPOSER'S. The conversation is drawn per contact (MessagesView keys it by the contact), so looking
// at another contact while a send is out unmounts the composer that pressed Send. The send used to live in that
// composer: its busy flag, its answer and the emptying of the draft afterwards all died with it, so the send went
// through while the kept draft still held the words, and coming back offered the message already sent to be sent again
// (with Send lit, as nothing said a send was still out), and a refusal or a failure was never heard. Now the send is a
// run in the operations ledger, one per contact (`sendKey`): the run itself empties the draft once the outbox took the
// words, and its end waits there for whichever composer opens on that contact next. A composer only reads the run.

/** Where the message goes: a contact, and the thread it continues, if any. */
export interface ComposerTarget {
    readonly to: string | undefined;
    readonly thread: string | undefined;
}

/** How a send ended, for the line under the composer. */
export type SendResult = { readonly state: `queued`; readonly thread: string } | { readonly state: `refused` | `asked`; readonly reason: string };

/** A file's bytes as base64, read in slices so a large one never builds one enormous argument list. */
export const base64Of = async (file: Blob): Promise<string> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const SLICE = 0x8000;
    let binary = ``;
    for (let at = 0; at < bytes.length; at += SLICE) {
        binary += String.fromCharCode(...bytes.subarray(at, at + SLICE));
    }
    return btoa(binary);
};

/** Why these files cannot go together, or undefined when they can. */
export const filesProblem = (files: readonly Pick<File, `size`>[]): string | undefined => {
    if (files.length > S2S_MESSAGE_FILES_MAX) {
        return t(`sandbox.messages.composer.tooManyFiles`, { max: S2S_MESSAGE_FILES_MAX });
    }
    const total = files.reduce((sum, file) => sum + file.size, 0);
    return total > S2S_MESSAGE_BYTES_MAX ? t(`sandbox.messages.composer.tooLarge`, { max: formatBytes(S2S_MESSAGE_BYTES_MAX) }) : undefined;
};

// What was being written and not sent, by the draft's name (a contact in a sandbox), kept while the page lives: looking at
// another conversation and coming back finds the words, the subject and the files picked where they were left, as in any
// chat. The composer's fields read and write the entry itself rather than a copy, so the send that empties it (outside
// any composer) empties every composer open on it. A composer with no name for its draft keeps one of its own here
// while it lives, under a name nobody else can hold.
interface Draft {
    readonly text: string;
    readonly subject: string;
    readonly files: readonly File[];
    /** The message it answers, whose thread it goes into whatever the conversation's latest is. */
    readonly answers?: S2sThreadMessage | undefined;
}
type DraftName = string | symbol;
// allow(module-state): unsent words per contact, outliving the composer that holds them and emptied by the send that took them
const drafts = shallowReactive(new Map<DraftName, Draft>());
const NO_FILES: readonly File[] = [];

const sameDraft = (one: Draft, other: Draft): boolean =>
    one.text === other.text && one.subject === other.subject && one.answers?.id === other.answers?.id && one.files.length === other.files.length && one.files.every((file, at) => file === other.files[at]);

/** The ledger key of the send to one contact: one at a time, its end kept for whichever composer opens on it next. */
const sendKey = (to: string): string => `messages/${to}/send`;

// The outbox's form of what was written: the words, each file as base64 under its own name, and the thread it continues
// (with the message it answers, when it answers one), or, starting one, its subject.
const outgoing = async (to: string, thread: string | undefined, written: Draft): Promise<S2sMessageSendInput> => {
    const attachments: S2sAttachment[] = await Promise.all(written.files.map(async (file) => ({ name: file.name, data: await base64Of(file) })));
    const message: S2sMessageSendInput = { to, text: written.text, files: attachments };
    const titled = written.subject.trim();
    if (written.answers !== undefined) {
        message.thread = written.answers.thread;
        message.replyTo = written.answers.id;
    } else if (thread !== undefined) {
        message.thread = thread;
    } else if (titled !== ``) {
        message.subject = titled;
    }
    return message;
};

/**
 * Sends what the draft named `draft` holds to `to`, into `thread` or a thread of its own, as the ledger's run under
 * `sendKey(to)`. Once the outbox takes it the draft is emptied, but only if it still holds what went: words typed while
 * the send was out are the reader's next message, not this one. Quiet: a message taken shows in the conversation, and
 * a refusal or a failure waits for the composer that next opens on the contact. Answers how it ended, or undefined when
 * a send to that contact was already going, or it failed (the run keeps why).
 */
const sendDraft = async (api: MessagesApi, to: string, thread: string | undefined, draft: DraftName): Promise<SendResult | undefined> => {
    const written = drafts.get(draft);
    if (written === undefined) {
        return undefined;
    }
    const run = await startOperation<SendResult>(sendKey(to), {
        what: t(`sandbox.messages.composer.send`),
        quiet: true,
        failed: t(`sandbox.messages.composer.failed`),
        task: async () => {
            const outcome = await api.send(await outgoing(to, thread, written));
            const ended: SendResult = outcome.state === `queued` ? { state: `queued`, thread: outcome.thread } : { state: outcome.state, reason: outcome.reason };
            const now = drafts.get(draft);
            if (ended.state === `queued` && now !== undefined && sameDraft(now, written)) {
                drafts.delete(draft);
            }
            void threadsChanged();
            return ended;
        },
    });
    return run?.state === `done` ? run.value : undefined;
};

/** The ledger key of one undelivered message sent again: kept, so however often its conversation is opened it goes once. */
export const resendKey = (message: string): string => `messages/resend/${message}`;

/**
 * Sends the words of a message that was not delivered again, as a new message in its thread, under `resendKey`. Kept,
 * as the answer can never be asked for again: a reader who looked at another contact while it went, or comes back
 * later, finds it went (and is offered no second go) or why it did not. Answers the ended run, or undefined when one
 * is already going.
 */
export const resendMessage = (
    api: MessagesApi,
    message: Pick<S2sThreadMessage, `id` | `contact` | `thread` | `text`>,
): Promise<Operation<S2sMessageSendOutcome> | undefined> =>
    startOperation<S2sMessageSendOutcome>(resendKey(message.id), {
        what: t(`sandbox.messages.chat.resend`),
        quiet: true,
        keep: true,
        failed: t(`sandbox.messages.composer.failed`),
        task: async () => {
            const outcome = await api.send({ to: message.contact, thread: message.thread, text: message.text, files: [] });
            void threadsChanged();
            return outcome;
        },
    });

/** One message being written; `draft` names where its unsent words are kept between visits, none keeps nothing. */
export const useComposer = (target: MaybeRefOrGetter<ComposerTarget>, draft?: string) => {
    const api = useMessagesApi();
    const key: DraftName = draft ?? Symbol(`composer`);
    if (draft === undefined && getCurrentScope() !== undefined) {
        onScopeDispose(() => drafts.delete(key));
    }
    const write = (patch: Partial<Draft>): void => {
        const next: Draft = { text: ``, subject: ``, files: NO_FILES, ...drafts.get(key), ...patch };
        if (next.text === `` && next.subject === `` && next.files.length === 0 && next.answers === undefined) {
            drafts.delete(key);
        } else {
            drafts.set(key, next);
        }
    };
    const text = computed({ get: () => drafts.get(key)?.text ?? ``, set: (words: string) => write({ text: words }) });
    const subject = computed({ get: () => drafts.get(key)?.subject ?? ``, set: (titled: string) => write({ subject: titled }) });
    const files = computed({ get: () => drafts.get(key)?.files ?? NO_FILES, set: (picked: readonly File[]) => write({ files: picked }) });
    const answers = computed({ get: () => drafts.get(key)?.answers, set: (message: S2sThreadMessage | undefined) => write({ answers: message }) });

    // The send to this contact, whoever pressed it: going, or how it ended until read and left.
    const run = useOperation<SendResult>(() => sendKey(toValue(target).to ?? ``));

    const problem = computed(() => filesProblem(files.value));
    const ready = computed(() => toValue(target).to !== undefined && (text.value.trim() !== `` || files.value.length > 0) && problem.value === undefined);

    /** Adds picked files, a file of the same name replacing the one already there. */
    const addFiles = (picked: readonly File[]): void => {
        const names = new Set(picked.map((file) => file.name));
        files.value = [...files.value.filter((file) => !names.has(file.name)), ...picked];
    };
    const removeFile = (name: string): void => {
        files.value = files.value.filter((file) => file.name !== name);
    };

    const send = async (): Promise<SendResult | undefined> => {
        const { to, thread } = toValue(target);
        if (to === undefined || !ready.value || run.busy.value) {
            return undefined;
        }
        return sendDraft(api, to, thread, key);
    };

    return { text, subject, files, answers, sending: run.busy, result: run.value, failure: run.failure, problem, ready, addFiles, removeFile, send };
};
