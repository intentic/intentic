import { sandboxRef } from "@intentic/extension-api";
import { computed, watch, type Ref } from "vue";
import { z } from "zod";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { commitMessageKey, removeStoredValue, storedJson, storeJson } from "../../../../app/storage/browserStorage";

// The commit box's draft: one value, empty until a From-chip click fills it as a subject line; typing is
// always untouchable, a fill may only replace its own output. Lives as a per-sandbox, localStorage-backed
// module singleton so it outlives the Changes panel being unmounted; the account's, so sign-out takes it.

const storageKey = commitMessageKey;

// The box's text and, when it still matches what a From-chip fill wrote, that same text as the fill's claim.
// Stored together in one record so they can't disagree across a reload.
interface StoredDraft {
    readonly message: string;
    readonly filled?: string;
}

// A record of another shape (an older build's, a hand edit) is no draft, rather than a box holding `undefined`.
const StoredDraftSchema: z.ZodType<StoredDraft> = z.object({ message: z.string(), filled: z.string().optional() });

// Storage unavailable or unreadable; degrade to an in-memory draft for this page's lifetime.
const read = (sandboxId: string | undefined): StoredDraft =>
    (sandboxId === undefined ? undefined : storedJson(storageKey(sandboxId), StoredDraftSchema)) ?? { message: `` };

const { activeSandboxId } = useSandbox();

// Current draft text; empty is also what a successful commit leaves behind. Each sandbox's draft and claim come back
// together from its own record, so neither leaks across a switch.
const draft = sandboxRef(() => read(activeSandboxId.value).message);

// Exact text of the last fill, while still verbatim in the box; undefined means the box is the user's.
const filled = sandboxRef<string | undefined>(() => read(activeSandboxId.value).filled);

export const commitMessage = computed<string>({
    get: () => draft.value,
    set: (message) => {
        // Any write other than the fill's own output ends the claim; set before draft so watchers see final state.
        if (message !== filled.value) {
            filled.value = undefined;
        }
        draft.value = message;
    },
});

// True when the box holds only whitespace, which reads as empty (the Commit button already calls it so).
// Checked via trim, not by normalizing the draft itself, so a space just typed before the first word is not eaten.
const isBlank = (message: string): boolean => message.trim() === ``;

// True when the box holds non-blank text that isn't the fill's own line — the one check that decides whether
// a From chip may write into it. Defined once so the panel's notice and the guard below can't disagree.
export const boxIsYours = computed(() => !isBlank(draft.value) && draft.value !== filled.value);

// Fills the box from a From-chip click; declines when the box holds anything but a blank or the fill's own last line.
export const fillCommitMessage = (message: string): void => {
    if (boxIsYours.value) {
        return;
    }
    filled.value = message;
    draft.value = message;
};

// Withdraws a fill's line when the box still holds exactly it (or only whitespace); a message the user has since
// edited stays untouched.
export const clearFilledMessage = (): void => {
    if (isBlank(draft.value) || (filled.value !== undefined && draft.value === filled.value)) {
        draft.value = ``;
    }
    filled.value = undefined;
};

// Keeps the box in step with a lit chip's message as it is drafted, so a sentence that arrives after the click
// still lands. Routes through fillCommitMessage/clearFilledMessage, so typed text is still never overwritten.
export const followFilledMessage = (source: Ref<string | undefined>): void => {
    watch(source, (message) => (message === undefined ? clearFilledMessage() : fillCommitMessage(message)));
};

// Session the commit is named after, kept at module scope so the ask outlives the Changes panel being unmounted.
export const namedAfter = sandboxRef<string | undefined>(() => undefined);

// Sets who the commit is named after; withdrawing (undefined) also clears whatever chip last filed.
export const nameCommitAfter = (id: string | undefined): void => {
    namedAfter.value = id;
    if (id === undefined) {
        clearFilledMessage();
    }
};

// Ends the box's draft with the commit that recorded it, as the commit's run ends (useChanges `commitRepos`), not the
// panel that pressed: that panel may be closed by then, and a box cleared whatever it held wiped a message typed while
// the commit ran. Only the message it committed goes, since text typed into the box meanwhile is the next commit's, and
// the naming ask it fulfilled goes with it, or a message still being drafted would fill the NEXT commit's box.
export const clearCommittedMessage = (committed: string): void => {
    if (draft.value === committed) {
        commitMessage.value = ``;
    }
    nameCommitAfter(undefined);
};

// Watches both draft and filled — a claim can end without the text changing, and that alone must repersist.
watch([draft, filled], ([message, claim]) => {
    const sandboxId = activeSandboxId.value;
    if (sandboxId === undefined) {
        return;
    }
    // A blank box persists as no record at all, so nothing carries across a reload. Storage unavailable (private
    // mode): the in-memory draft still holds for this page.
    if (isBlank(message)) {
        removeStoredValue(storageKey(sandboxId));
        return;
    }
    storeJson(storageKey(sandboxId), { message, ...(claim === undefined ? {} : { filled: claim }) } satisfies StoredDraft);
});
