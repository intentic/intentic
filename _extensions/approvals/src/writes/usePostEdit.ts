import type { ApprovalSummary, PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { sandboxShallowRef } from "@intentic/extension-api";
import type { NoticeModel } from "@intentic/extension-ui";
import { type ComputedRef, computed, getCurrentScope, onScopeDispose, type WritableComputedRef } from "vue";
import { host } from "../host";
import { t } from "../i18n.js";
import { type PostEdit, postEdit } from "../postText";

// A post's words under the caret (PostText.vue), saved as typed, with a baseline so reading never writes. Posts only: an
// edited action would approve something never proposed, so a bad one is rejected instead.
//
// The words and their write are this window's, not the page's: held in the page, the last 700 ms of typing were sent by
// a timer the page had already lost when the reader went to read the agent's chat, through a mutation the page had
// disposed, and a refusal was heard by nobody. So the post open for writing is module state of this sandbox, its waiting
// write is the host's (`api.autosave`, under the approval's id), and every way out sends it at once: leaving the words,
// opening another post, approving, the editor going with its row or its page, the page itself closing. A refusal keeps the
// post open on the reader's words, said beside them, and as a receipt when no queue is open to say it.

// Long enough that typing is one write, not thirty; short enough Approve can't outrun the save.
const SAVE_AFTER_MS = 700;

const keyOf = (id: string): string => `posts/${encodeURIComponent(id)}`;

// The one post under the caret: what the daemon holds as far as this window knows (as opened, moved on by each write that
// landed), the fields as typed, and the fields last handed over to be written.
interface OpenPost {
    readonly base: PostApprovalSummary;
    readonly content: string;
    readonly title: string;
    readonly handed?: { readonly content: string; readonly title: string } | undefined;
}
const opened = sandboxShallowRef<OpenPost | undefined>(() => undefined);

// allow(module-state): how many queues are open in this window, so a refusal nobody can see is said as a receipt.
let watching = 0;

// What the queue runs once a write landed: its re-read, captured where the words were typed. The cache outlives the page.
type Reread = () => Promise<void>;

// One write: the post whole, as it stood when the words were handed over, with the reader's changes on it.
interface Handed {
    readonly target: PostApprovalSummary;
    readonly changes: PostEdit;
}

// What a refusal says beyond the app's own sentence, if anything.
export const reasonOf = (error: Error | undefined): string | undefined => (error === undefined || error.message.length === 0 ? undefined : error.message);

const writeOf =
    (reread: Reread) =>
    async ({ target, changes }: Handed): Promise<void> => {
        try {
            await host().sandbox.rpc.approvals.upsert({ ...target, ...changes });
        } catch (error) {
            if (watching === 0) {
                host().notify.queue({ tone: `problem`, title: t(`approvalsView.couldntSaveChanges`), detail: reasonOf(error instanceof Error ? error : undefined) });
            }
            throw error;
        }
        const now = opened.value;
        if (now?.base.id === target.id) {
            opened.value = { ...now, base: { ...target, ...changes } };
        }
        void reread();
    };

// Hands the open post's words to the host, unless they are on disk already or on their way: `delayMs` from now, or at
// once. A refused write is handed again, the reader's words being the retry.
const hand = (reread: Reread, delayMs: number): void => {
    const post = opened.value;
    if (post === undefined) {
        return;
    }
    const key = keyOf(post.base.id);
    const changes = postEdit(post.base, post);
    if (changes === undefined) {
        host().autosave.forget(key);
        return;
    }
    const refused = host().autosave.of(key)?.state === `failed`;
    if (!refused && post.handed?.content === post.content && post.handed.title === post.title) {
        return;
    }
    opened.value = { ...post, handed: { content: post.content, title: post.title } };
    host().autosave.save(key, { target: post.base, changes }, writeOf(reread), delayMs);
};

// Sends the open post's words now and waits for them; whether they are on disk.
const send = async (reread: Reread): Promise<boolean> => {
    const post = opened.value;
    if (post === undefined) {
        return true;
    }
    const key = keyOf(post.base.id);
    hand(reread, 0);
    await host().autosave.flush(key);
    return host().autosave.of(key)?.state !== `failed`;
};

const nothing: Reread = () => Promise.resolve();

/** Sends the words under the caret now, from outside the queue (an approve-all run): whether they are on disk. */
export const flushOpenPost = (): Promise<boolean> => send(nothing);

/**
 * The editor of post `id` going (its row or its page unmounting): what waits is sent now rather than after the debounce.
 * With no queue left open and the words on disk, the post is put down; a refused one stays open on the reader's words.
 */
export const leavePost = (id: string): void => {
    if (opened.value?.base.id !== id) {
        return;
    }
    void send(nothing).then((written) => {
        if (written && watching === 0 && opened.value?.base.id === id) {
            opened.value = undefined;
        }
    });
};

export interface PostEditState {
    readonly isEditing: (item: ApprovalSummary) => boolean;
    /** Open a post for editing, once whatever was open before it is on disk. */
    readonly open: (post: PostApprovalSummary) => Promise<void>;
    /** Write anything pending and close the editor; a refused write keeps it open. */
    readonly close: () => Promise<void>;
    /** Write anything pending, leaving the editor open: whether it is on disk. Call before acting on a post's text. */
    readonly flush: () => Promise<boolean>;
    readonly content: WritableComputedRef<string>;
    readonly title: WritableComputedRef<string>;
    /** Restart the debounce, bound to the fields' input. */
    readonly touch: () => void;
    /** The post's length as it stands, counting unsaved keystrokes. */
    readonly liveLength: (post: PostApprovalSummary) => number;
    readonly anyOpen: ComputedRef<boolean>;
    /** Why the open post's words are not on disk, kept until they are. */
    readonly refusal: ComputedRef<NoticeModel | undefined>;
}

/** The queue's door to the post under the caret; call where the page sets up. `reread` re-reads the queue once a write landed. */
export const usePostEdit = (reread: Reread = nothing): PostEditState => {
    if (getCurrentScope() !== undefined) {
        watching += 1;
        onScopeDispose(() => (watching -= 1));
    }
    const field = (name: `content` | `title`): WritableComputedRef<string> =>
        computed({
            get: () => opened.value?.[name] ?? ``,
            set: (value) => {
                const post = opened.value;
                if (post !== undefined) {
                    opened.value = { ...post, [name]: value };
                }
            },
        });

    return {
        isEditing: (item) => opened.value?.base.id === item.id,
        open: async (post) => {
            if (!(await send(reread))) {
                return;
            }
            opened.value = { base: post, content: post.content, title: post.title ?? `` };
        },
        close: async () => {
            const closing = opened.value?.base.id;
            const written = await send(reread);
            // Leaving one post's words for another's runs this close and that open at once: the open must not be undone
            // by the close's write landing after it.
            if (written && opened.value?.base.id === closing) {
                opened.value = undefined;
            }
        },
        flush: () => send(reread),
        content: field(`content`),
        title: field(`title`),
        touch: () => hand(reread, SAVE_AFTER_MS),
        // Reads the live field, not the row, so the footer's count moves with each keystroke, not the last save.
        liveLength: (post) => (opened.value?.base.id === post.id ? opened.value.content.length : post.content.length),
        anyOpen: computed(() => opened.value !== undefined),
        refusal: computed(() => {
            const post = opened.value;
            const record = post === undefined ? undefined : host().autosave.of(keyOf(post.base.id));
            return record?.state === `failed`
                ? { tone: `danger`, title: t(`approvalsView.couldntSaveChanges`), detail: reasonOf(record.error) }
                : undefined;
        }),
    };
};
