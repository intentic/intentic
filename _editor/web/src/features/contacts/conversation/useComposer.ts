import { S2S_MESSAGE_BYTES_MAX, S2S_MESSAGE_FILES_MAX } from "@intentic/sandbox-contract/schemas/s2s";
import { SEND_FILE_BYTES_MAX, type SendSource, type SendTarget } from "@intentic/sandbox-contract/schemas/sends";
import type { S2sAttachment, S2sMessageSendOutcome, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import type { NoticeModel } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { computed, type MaybeRefOrGetter, shallowRef, toValue } from "vue";
import {
    type DraftFile,
    type DraftPlace,
    type FileElsewhere,
    keepMessageDraft,
    type MessageDraft,
    messageDraft,
} from "../../../models/contacts/messageDrafts";
import { type MessagesApi, type S2sMessageSendInput, useMessagesApi } from "../../../models/contacts/messagesApi";
import { threadsChanged } from "../../../models/contacts/useMessages";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { canSendTo } from "../../../models/send-to/sendFiles";
import { carrySend } from "../../../models/send-to/sendJobs";
import { uploadToSend } from "../../../models/send-to/uploadFiles";
import { type Operation, type OperationReport, startOperation, useOperation } from "../../../workbench/operations/operations";

// ONE MESSAGE BEING WRITTEN: its words, an optional subject (a new thread's only; a reply keeps its thread's), and the
// files picked for it, held to the limits before anything is sent (S2S_MESSAGE_FILES_MAX files, S2S_MESSAGE_BYTES_MAX in the
// message itself). Files past that, or that are on a connected computer, are the sandbox's to carry (`sends` in the
// contract): the ones picked here are put into it first, in parts. Sending files it in the outbox and answers at once: queued, refused in words, or held for a person's yes
// (an agent's send under the guard; a person's own never is, but the answer is read as the contract allows).
//
// THE SEND IS NOT THE COMPOSER'S. The conversation is drawn per contact (ContactsView keys it by the contact), so looking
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

const isElsewhere = (file: DraftFile): file is FileElsewhere => `source` in file;
const sizeOf = (files: readonly Pick<File, `size`>[]): number => files.reduce((sum, file) => sum + file.size, 0);
// More than a message holds itself.
const isCarried = (files: readonly DraftFile[]): boolean => sizeOf(files) > S2S_MESSAGE_BYTES_MAX || files.some(isElsewhere);

/** Why these files cannot go together, or undefined when they can; `carries` is whether the sandbox takes larger ones than a message holds. */
export const filesProblem = (files: readonly Pick<File, `size`>[], carries: boolean): string | undefined => {
    if (files.length > S2S_MESSAGE_FILES_MAX) {
        return t(`sandbox.contacts.composer.tooManyFiles`, { max: S2S_MESSAGE_FILES_MAX });
    }
    if (carries) {
        return files.some(({ size }) => size > SEND_FILE_BYTES_MAX)
            ? t(`sandbox.contacts.composer.fileTooLarge`, { max: formatBytes(SEND_FILE_BYTES_MAX) })
            : undefined;
    }
    return sizeOf(files) > S2S_MESSAGE_BYTES_MAX ? t(`sandbox.contacts.composer.tooLarge`, { max: formatBytes(S2S_MESSAGE_BYTES_MAX) }) : undefined;
};

const NO_FILES: readonly DraftFile[] = [];
const EMPTY: MessageDraft = { text: ``, subject: ``, files: NO_FILES };

// Where a composer's words are kept (messageDrafts.ts): a contact's draft, or, for a composer named none, one of its own
// while it lives. Its fields read and write the draft itself rather than a copy, so the send that empties it (outside any
// composer) empties every composer open on it.
interface DraftSlot {
    readonly read: () => MessageDraft | undefined;
    readonly keep: (draft: MessageDraft | undefined) => void;
}
const slotOf = (place: DraftPlace | undefined): DraftSlot => {
    if (place !== undefined) {
        return { read: () => messageDraft(place), keep: (draft) => keepMessageDraft(place, draft) };
    }
    const own = shallowRef<MessageDraft>();
    return { read: () => own.value, keep: (draft) => void (own.value = draft) };
};

const sameDraft = (one: MessageDraft, other: MessageDraft): boolean =>
    one.text === other.text &&
    one.subject === other.subject &&
    one.answers?.id === other.answers?.id &&
    one.chat === other.chat &&
    one.files.length === other.files.length &&
    one.files.every((file, at) => file === other.files[at]);

/** The ledger key of the send to one contact: one at a time, its end kept for whichever composer opens on it next. */
const sendKey = (to: string): string => `contacts/${to}/send`;

// The outbox's form of what was written: the words, each file as base64 under its own name, and the thread it continues
// (with the message it answers, when it answers one), or, starting one, its subject.
const outgoing = async (to: string, thread: string | undefined, written: MessageDraft): Promise<S2sMessageSendInput> => {
    const held = written.files.filter((file): file is File => !isElsewhere(file));
    const attachments: S2sAttachment[] = await Promise.all(held.map(async (file) => ({ name: file.name, data: await base64Of(file) })));
    return { to, text: written.text, files: attachments, ...placeOf(thread, written) };
};
// Where in the conversation it goes, and the chat over there it is for when one was picked.
const placeOf = (
    thread: string | undefined,
    { answers, subject, chat }: MessageDraft,
): Pick<S2sMessageSendInput, `thread` | `replyTo` | `subject` | `chat`> => {
    const to = chat === undefined ? {} : { chat };
    if (answers !== undefined) {
        return { thread: answers.thread, replyTo: answers.id, ...to };
    }
    const titled = subject.trim();
    return { ...(thread !== undefined ? { thread } : titled === `` ? {} : { subject: titled }), ...to };
};

// The same with files past what a message holds: what is on this computer goes into the sandbox first, which then puts all
// of it in the outbox. How far that is, is `report`'s in percent of the whole.
const carry = async (to: string, thread: string | undefined, written: MessageDraft, report: OperationReport<number>): Promise<SendResult> => {
    const at = activeSandboxId.value ?? ``;
    const uploads = written.files.filter((file): file is File => !isElsewhere(file));
    const total = Math.max(1, sizeOf(uploads));
    const sources: SendSource[] = [];
    let before = 0;
    for (const file of written.files) {
        if (isElsewhere(file)) {
            sources.push(file.source);
            continue;
        }
        sources.push(
            await uploadToSend(file, { at, signal: report.signal, onProgress: (loaded) => report.progress(((before + loaded) / total) * 100) }),
        );
        before += file.size;
    }
    const target: SendTarget = { kind: `contact`, contact: to, text: written.text, ...placeOf(thread, written) };
    const job = await carrySend(at, { sources, to: target });
    if (job?.state !== `sent` || job.message === undefined) {
        throw new Error(job === undefined ? t(`sendTo.restarted`) : (job.error ?? t(`sendTo.failedPlain`)));
    }
    return { state: `queued`, thread: job.message.thread };
};

const endOf = (outcome: S2sMessageSendOutcome): SendResult =>
    outcome.state === `queued` ? { state: `queued`, thread: outcome.thread } : { state: outcome.state, reason: outcome.reason };

/**
 * Sends what the draft in `slot` holds to `to`, into `thread` or a thread of its own, as the ledger's run under
 * `sendKey(to)`. Once the outbox takes it the draft is emptied, but only if it still holds what went: words typed while
 * the send was out are the reader's next message, not this one. Quiet: a message taken shows in the conversation, and
 * a refusal or a failure waits for the composer that next opens on the contact. Answers how it ended, or undefined when
 * a send to that contact was already going, or it failed (the run keeps why).
 */
const sendDraft = async (api: MessagesApi, to: string, thread: string | undefined, slot: DraftSlot): Promise<SendResult | undefined> => {
    const written = slot.read();
    if (written === undefined) {
        return undefined;
    }
    const run = await startOperation<SendResult, NoticeModel, number>(sendKey(to), {
        what: t(`sandbox.contacts.composer.send`),
        quiet: true,
        failed: t(`sandbox.contacts.composer.failed`),
        task: async (report) => {
            const ended = isCarried(written.files)
                ? await carry(to, thread, written, report)
                : endOf(await api.send(await outgoing(to, thread, written)));
            const now = slot.read();
            if (ended.state === `queued` && now !== undefined && sameDraft(now, written)) {
                slot.keep(undefined);
            }
            void threadsChanged();
            return ended;
        },
    });
    return run?.state === `done` ? run.value : undefined;
};

/** The ledger key of one undelivered message sent again: kept, so however often its conversation is opened it goes once. */
export const resendKey = (message: string): string => `contacts/resend/${message}`;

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
        what: t(`sandbox.contacts.chat.resend`),
        quiet: true,
        keep: true,
        failed: t(`sandbox.contacts.composer.failed`),
        task: async () => {
            const outcome = await api.send({ to: message.contact, thread: message.thread, text: message.text, files: [] });
            void threadsChanged();
            return outcome;
        },
    });

/** One message being written; `draft` says whose unsent words these are, none keeps them no longer than the composer. */
export const useComposer = (target: MaybeRefOrGetter<ComposerTarget>, draft?: DraftPlace) => {
    const api = useMessagesApi();
    const slot = slotOf(draft);
    const field = <Name extends keyof MessageDraft>(name: Name) =>
        computed({
            get: (): MessageDraft[Name] => (slot.read() ?? EMPTY)[name],
            set: (value) => slot.keep({ ...EMPTY, ...slot.read(), [name]: value }),
        });
    const text = field(`text`);
    const subject = field(`subject`);
    const files = field(`files`);
    const answers = field(`answers`);
    const chat = field(`chat`);

    // The send to this contact, whoever pressed it: going, or how it ended until read and left.
    const run = useOperation<SendResult, NoticeModel, number>(() => sendKey(toValue(target).to ?? ``));

    const problem = computed(() => filesProblem(files.value, canSendTo.value));
    const ready = computed(
        () => toValue(target).to !== undefined && (text.value.trim() !== `` || files.value.length > 0) && problem.value === undefined,
    );

    /** Adds picked files, a file of the same name replacing the one already there. */
    const addFiles = (picked: readonly DraftFile[]): void => {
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
        return sendDraft(api, to, thread, slot);
    };

    return {
        text,
        subject,
        files,
        answers,
        chat,
        sending: run.busy,
        progress: run.progress,
        result: run.value,
        failure: run.failure,
        problem,
        ready,
        addFiles,
        removeFile,
        send,
    };
};
