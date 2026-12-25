import { downloadAddress } from "../../app/environments/nativeApp";

// How long a saved file's address outlives the press that saved it, in milliseconds. A browser may start the download a
// beat later, and the Android app is only handed the address: it asks the page for the bytes after the press is over
// (Downloads.kt), so an address dropped at once saved nothing there and said nothing either.
const HOLD_MS = 60_000;

const linkTo = (url: string, name: string): HTMLAnchorElement => {
    const link = document.createElement(`a`);
    link.href = downloadAddress(url, name);
    link.rel = `noopener`;
    return link;
};

/**
 * Saves the file a sandbox sends from an address, through a detached link rather than the page: an attachment answer
 * never replaces what is on screen. A browser saves it as the answer names it. The Android app saves it itself, from the
 * address alone, so it is told `name` (nativeApp.ts `downloadAddress`).
 */
export const saveAddress = (url: string, name: string): void => linkTo(url, name).click();

/** Saves bytes this page already holds as a file called `name`: a browser's download, or the Android app's Downloads. */
export const saveBlob = (blob: Blob, name: string): void => {
    const url = URL.createObjectURL(blob);
    const link = linkTo(url, name);
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), HOLD_MS);
};
