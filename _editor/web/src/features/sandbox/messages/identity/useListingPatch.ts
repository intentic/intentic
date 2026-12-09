import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { S2S_LISTING } from "../../../../lib/queryKeys";
import { draftOf, draftProblem, type ListingDraft, listingOf, useListing } from "../../../../models/messages/directory";
import { useMessagesApi } from "../../../../models/messages/messagesApi";
import { useIdentityWrite } from "./useIdentityWrite";

// ONE CHANGE TO THE LISTING, saved on its own: the profile's words and the directory switch each send the listing as it is
// saved with only their own part changed, since the card is signed whole. The daemon keeps the words while unlisted and
// signs and announces them again only while listed, so writing the profile first and listing it later is the same as
// the other way round.

export const useListingPatch = () => {
    const api = useMessagesApi();
    const { view } = useListing(true);
    const { busy, notice, run } = useIdentityWrite();

    /** The saved listing as its fields edit it, for a field to start from. */
    const draft = (): ListingDraft | undefined => (view.value === undefined ? undefined : draftOf(view.value.listing));

    /** Saves the saved listing with `change` made to it; false when it was refused, or cannot be saved as changed. */
    const save = async (what: string, change: (draft: ListingDraft) => void, failed: string): Promise<boolean> => {
        const changed = draft();
        if (changed === undefined) {
            return false;
        }
        change(changed);
        if (draftProblem(changed) !== undefined) {
            return false;
        }
        return run(what, () => api.saveListing(listingOf(changed)), failed, S2S_LISTING);
    };

    return { view, listing: computed(() => view.value?.listing), busy, notice, draft, save };
};

/** The directory switch: on or off at the press, held there while the save is in flight, then what the daemon answered.
 *  Settings ▸ Messages draws it (DirectoryListing), and so does the add-contact pane's invitation to be listed. */
export const useListedSwitch = () => {
    const t = useT();
    const { view, busy, notice, save } = useListingPatch();
    const pending = ref<boolean>();
    const listed = computed(() => pending.value ?? view.value?.listing.listed ?? false);
    const setListed = async (on: boolean): Promise<void> => {
        if (busy.value !== undefined) {
            return;
        }
        pending.value = on;
        await save(
            `listed`,
            (draft) => {
                draft.listed = on;
            },
            t(`sandbox.messages.listing.saveFailed`),
        );
        pending.value = undefined;
    };
    return { view, busy, notice, listed, setListed };
};
