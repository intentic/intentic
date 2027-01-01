import type { PostApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { sandboxShallowRef } from "@intentic/extension-api";
import type { NoticeModel } from "@intentic/extension-ui";
import { type ComputedRef, computed, getCurrentScope, onScopeDispose, type WritableComputedRef } from "vue";
import { host } from "../host";
import { t } from "../i18n.js";
import { type PostEdit, postEdit } from "../postText";

// A post's words under the caret (PostText.vue), saved as typed, with a baseline so reading never writes. Posts only: an
// edited action would approve something never proposed, so a bad one is rejected instead.
//
// The words and their write are this window's, not the card's: held in the card, the last 700 ms of typing were sent by
// a timer the card had already lost when the reader went to read the agent's chat, through a mutation the card had
// disposed, and a refusal was heard by nobody. So the post open for writing is module state of this sandbox, its waiting
// write is the host's (`api.autosave`, under the approval's id), and every way out sends it at once: leaving the words,
// opening another post, approving, the editor going with its card, the page itself closing. A refusal keeps the post open on
// the reader's words, said on its card, and as a receipt when its card is not open to say it.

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

// The items with a card open in this window, and how many each, so a refusal nobody can see is said as a receipt.
const carded = new Map<string, number>();

// What the queue runs once a write landed: its re-read, captured where the words were typed. The cache outlives the card.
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
            if (!carded.has(target.id)) {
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

/**
 * The editor of post `id` going with its card: what waits is sent now rather than after the debounce. With no card of it
 * left open and the words on disk, the post is put down; a refused one stays open on the reader's words.
 */
export const leavePost = (id: string): void => {
    if (opened.value?.base.id !== id) {
        return;
    }
    void send(nothing).then((written) => {
        if (written && !carded.has(id) && opened.value?.base.id === id) {
            opened.value = undefined;
        }
    });
};

export interface PostEditState {
    /** Its words are the ones under the caret. */
    readonly editing: ComputedRef<boolean>;
    /** Open a post for editing, once whatever was open before it is on disk. */
    readonly open: (post: PostApprovalSummary) => Promise<void>;
    /** Write anything pending and close the editor; a refused write keeps it open. */
    readonly close: () => Promise<void>;
    /** Write anything of this post's that is pending, leaving the editor open: whether it is on disk. Call before acting on its text. */
    readonly flush: () => Promise<boolean>;
    readonly content: WritableComputedRef<string>;
    readonly title: WritableComputedRef<string>;
    /** Restart the debounce, bound to the fields' input. */
    readonly touch: () => void;
    /** Why this post's words are not on disk, kept until they are. */
    readonly refusal: ComputedRef<NoticeModel | undefined>;
}

/** The door of item `id`'s card to the post under the caret; call where the card sets up. `reread` re-reads the queue once a write landed. */
export const usePostEdit = (id: string, reread: Reread = nothing): PostEditState => {
    if (getCurrentScope() !== undefined) {
        carded.set(id, (carded.get(id) ?? 0) + 1);
        onScopeDispose(() => {
            const left = (carded.get(id) ?? 1) - 1;
            if (left === 0) {
                carded.delete(id);
            } else {
                carded.set(id, left);
            }
        });
    }
    const here = (): boolean => opened.value?.base.id === id;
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
        editing: computed(here),
        open: async (post) => {
            if (!(await send(reread))) {
                return;
            }
            opened.value = { base: post, content: post.content, title: post.title ?? `` };
        },
        close: async () => {
            // Leaving one post's words for another's runs this close and that open at once: the open must not be undone
            // by the close's write landing after it.
            if (here() && (await send(reread)) && here()) {
                opened.value = undefined;
            }
        },
        flush: async () => !here() || (await send(reread)),
        content: field(`content`),
        title: field(`title`),
        touch: () => hand(reread, SAVE_AFTER_MS),
        refusal: computed(() => {
            const record = here() ? host().autosave.of(keyOf(id)) : undefined;
            return record?.state === `failed`
                ? { tone: `danger`, title: t(`approvalsView.couldntSaveChanges`), detail: reasonOf(record.error) }
                : undefined;
        }),
    };
};
