import { computed, type ComputedRef } from "vue";
import { useDevice } from "../../composables/useDevice.js";
import { shownAddress } from "./shownAddress.js";

// THE PHONE'S OWN SHARE SHEET (2026-12-25): a link made on a phone is made to be sent, and copying it leaves the sender to
// find the app and the person by hand. A phone's browser opens the sheet itself (`navigator.share`); a WebView has no such
// call, so the app names its own way at boot. Offered on a phone only: on a desktop a link is pasted.

export interface SharedAddress {
    readonly url: string;
    /** What the link is of: the sheet's title, and the subject of a mail. */
    readonly title?: string | undefined;
}

let hand: ((shared: SharedAddress) => void) | undefined;

export const provideAddressShare = (share: ((shared: SharedAddress) => void) | undefined): void => {
    hand = share;
};

const browserShare = (): ((shared: SharedAddress) => void) | undefined =>
    typeof navigator === `undefined` || typeof navigator.share !== `function`
        ? undefined
        : (shared) => {
              // allow(silent-catch): the sheet put away without choosing is a rejection too, and there is nothing to say about it.
              navigator.share({ url: shared.url, ...(shared.title === undefined ? {} : { title: shared.title }) }).catch(() => undefined);
          };

/** The way to this device's share sheet, as its owner reads the address; undefined on a desktop or where there is none. */
export const useAddressShare = (): ComputedRef<((shared: SharedAddress) => void) | undefined> => {
    const { mobile } = useDevice();
    return computed(() => {
        const share = mobile.value ? (hand ?? browserShare()) : undefined;
        return share === undefined ? undefined : (shared) => share({ ...shared, url: shownAddress(shared.url) });
    });
};
