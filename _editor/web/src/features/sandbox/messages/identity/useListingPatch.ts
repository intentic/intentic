import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { S2S_LISTING } from "../../../../lib/queryKeys";
import { draftOf, draftProblem, type ListingDraft, listingOf, useListing } from "../../../../models/messages/directory";
import { useMessagesApi } from "../../../../models/messages/messagesApi";
import { useIdentityWrite } from "./useIdentityWrite";

// ONE CHANGE TO THE LISTING, saved on its own: the profile's words and the directory switch each send the listing as it is
// saved with only their own part changed, since the card is signed whole. The daemon keeps the words while unlisted and
// signs and announces them again only while listed, so writing the profile first and listing it later is the same as
// the other way round.

const SWITCHES: ReadonlySet<string> = new Set([`list`, `unlist`]);

/** `part` is who asks: both hold each other's presses while a save is in flight, and each says only its own refusal. */
export const useListingPatch = (part: `profile` | `switch`) => {
    const api = useMessagesApi();
    const { view } = useListing(true);
    const { busy, notice: said, refused, dismiss: putAway, run } = useIdentityWrite(`listing`);
    const own = computed(() => refused.value !== undefined && SWITCHES.has(refused.value) === (part === `switch`));
    const notice = computed(() => (own.value ? said.value : undefined));
    const dismiss = (): void => {
        if (own.value) {
            putAway();
        }
    };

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

    return { view, listing: computed(() => view.value?.listing), busy, notice, dismiss, draft, save };
};

/** The directory switch: on or off at the press, held there while the save is in flight, then what the daemon answered.
 *  Settings ▸ Messages draws it (DirectoryListing), and so does the add-contact pane's invitation to be listed. */
export const useListedSwitch = () => {
    const t = useT();
    const { view, busy, notice, save } = useListingPatch(`switch`);
    const listed = computed(() => busy.value === `list` || (busy.value !== `unlist` && view.value?.listing.listed === true));
    const setListed = async (on: boolean): Promise<void> => {
        if (busy.value !== undefined) {
            return;
        }
        await save(
            on ? `list` : `unlist`,
            (draft) => {
                draft.listed = on;
            },
            t(`sandbox.messages.listing.saveFailed`),
        );
    };
    return { view, busy, notice, listed, setListed };
};
