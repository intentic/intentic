import type { Receipt } from "@intentic/extension-api";
import { computed, getCurrentScope, nextTick, onScopeDispose, reactive, type Ref, ref, type VNode, watch } from "vue";
import { t } from "../i18n/index.js";
import { dropHeldWrite, heldWriteOf, holdWrite, sendHeldWrite, watchHeldWrite } from "./heldWrites.js";
import { messageOr } from "./useAsyncAction.js";

// The state behind <InlineRename>: a name that reads as text until it is pressed. Per-instance factory, returned
// reactive() so refs unwrap in templates; what a commit writes is left to the caller. Conventions: focus+select on
// mount, enter=commit, esc=cancel, blur=commit, empty or unchanged = silent cancel, and a FAILED write keeps the
// field open with the typed name still in it, since throwing the draft away is the one thing the user cannot undo.
//
// A field can go before its write answers, or before Enter: a refetch moves the row, the view changes, and the blur that
// comes with the unmount commits. Held in the field, the refusal and the typed name then went with it. Given a key
// (`held`), the write is the kit's (composables/heldWrites.ts) rather than the field's: the field going commits what it holds, a
// refusal that lands with no field open on the key is said as a receipt, and the next field opened on it opens on the
// typed name with the reason beside it.

// Focus and select the input the moment it mounts (the @vue:mounted trick). The selection waits a tick because
// v-model writes the value in its OWN mounted hook, which runs after this one: selecting before that selects the
// empty string, and the caret then lands after the name instead of over it. Every field that opens over a name uses
// this, including those that draw their own (`@vue:mounted="focusInput"`).
export const focusInput = (vnode: VNode): void => {
    const el = vnode.el as HTMLInputElement;
    el.focus();
    void nextTick(() => el.select());
};

/** Where a rename is held when it must outlive the field it was typed in. */
export interface InlineRenameHeld {
    /** Names what is renamed (`agents/<id>/title`), so two fields on one thing share its write and its refusal. */
    readonly key: () => string | undefined;
    /** Says a refusal that landed with no field open on the key; the API's `notify.queue` takes it as it is. */
    readonly receipt?: ((receipt: Receipt) => void) | undefined;
}

// The kit's side of a held rename: the record under its key, a refusal put away, and the send. Read through functions,
// not computeds alone: a field going commits from its scope's disposal, past its computeds.
const heldSide = (held: InlineRenameHeld | undefined, write: (name: string) => Promise<void>, failed: () => string) => {
    const key = (): string | undefined => held?.key();
    const kept = () => {
        const at = key();
        return at === undefined ? undefined : heldWriteOf<string>(at);
    };
    return {
        key,
        kept,
        clear: (): void => {
            const at = key();
            if (at !== undefined && kept()?.state === `failed`) {
                dropHeldWrite(at);
            }
        },
        // Sends `name` through the kit under `at`; whether it landed.
        send: async (at: string, name: string): Promise<boolean> => {
            holdWrite(at, name, { write, failed, receipt: held?.receipt }, 0);
            await sendHeldWrite(at);
            return heldWriteOf(at) === undefined;
        },
    };
};

// A held field's ties to the kit, made as it sets up: it opens on a rename still on its way or refused while no field was
// open, a write it opened on closes it as it lands, and its going commits what it holds.
const followHeld = (side: ReturnType<typeof heldSide>, editing: Ref<boolean>, draft: Ref<string>, commit: () => Promise<void>): void => {
    const record = side.kept();
    if (record !== undefined) {
        editing.value = true;
        draft.value = record.draft;
    }
    watchHeldWrite(side.key);
    if (getCurrentScope() === undefined) {
        return;
    }
    watch(
        () => side.kept()?.state,
        (now, before) => {
            if (before === `saving` && now === undefined) {
                editing.value = false;
            }
        },
    );
    // The field going is a blur that may never fire (a browser drops it for a removed node): what it holds is committed,
    // and what the write comes to is the kit's from here.
    onScopeDispose(() => void commit());
};

export const createInlineRename = (
    /** The name as it stands, read at the moment editing begins and again to spot an unchanged commit. */
    current: () => string | undefined,
    /** Where a committed name goes. Throwing is how it reports failure; the message lands on `error`. Held, it may run
     *  after the field is gone, so it reads nothing of the field's. */
    write: (name: string) => Promise<void>,
    /** What to say when the write fails, in the words of whatever is being renamed; a function to say it in the language of the moment. */
    failure?: string | (() => string),
    /** Hands the write to the kit, under a key; absent, it is the field's own and goes with it. */
    held?: InlineRenameHeld,
) => {
    const editing = ref(false);
    const draft = ref(``);
    // An unheld write's own state; a held one's is the kit's record under its key.
    const writing = ref(false);
    const refused = ref<string | undefined>(undefined);
    // Blur fires before its click; suppresses that click's open handler, self-clearing for keyboard blurs.
    let suppressOpen = false;

    const failed = (): string => (typeof failure === `function` ? failure() : failure) ?? t(`ui.inlineRename.couldntRename`);
    const side = heldSide(held, write, failed);
    const isBusy = (): boolean => writing.value || side.kept()?.state === `saving`;
    const busy = computed(isBusy);
    const error = computed(() => {
        const record = side.kept();
        return record?.state === `failed` ? messageOr(record.error, failed()) : refused.value;
    });

    // A refusal is put away when the reader starts over or gives up, with the name it kept.
    const clearRefusal = (): void => {
        refused.value = undefined;
        side.clear();
    };

    const begin = (): void => {
        if (isBusy()) {
            return; // A rename is in flight; racing it would fight the write it is waiting on.
        }
        draft.value = current() ?? ``;
        clearRefusal();
        editing.value = true;
    };
    const cancel = (): void => {
        if (isBusy()) {
            return; // A write is in flight; closing now would drop a refusal while the save still completes.
        }
        editing.value = false;
        clearRefusal();
    };
    const send = async (name: string): Promise<void> => {
        const at = side.key();
        if (at !== undefined) {
            if (await side.send(at, name)) {
                editing.value = false;
            }
            return;
        }
        writing.value = true;
        refused.value = undefined;
        try {
            await write(name);
            editing.value = false;
        } catch (caught) {
            refused.value = messageOr(caught, failed());
        } finally {
            writing.value = false;
        }
    };
    const commit = async (): Promise<void> => {
        if (!editing.value || isBusy()) {
            return; // Enter already started this write; the unmount blur must not start a second one.
        }
        const trimmed = draft.value.trim();
        if (trimmed === `` || trimmed === (current() ?? ``)) {
            editing.value = false;
            clearRefusal();
            return; // Silent cancel: empty or unchanged, nothing to write.
        }
        await send(trimmed);
    };
    const blurCommit = (): void => {
        suppressOpen = true;
        setTimeout(() => (suppressOpen = false), 0);
        void commit();
    };
    const consumeSuppressedOpen = (): boolean => {
        const suppressed = suppressOpen;
        suppressOpen = false;
        return suppressed;
    };

    if (held !== undefined) {
        followHeld(side, editing, draft, commit);
    }

    return reactive({ editing, draft, busy, error, begin, cancel, commit, blurCommit, consumeSuppressedOpen, focusInput });
};

export type InlineRenameControl = ReturnType<typeof createInlineRename>;
