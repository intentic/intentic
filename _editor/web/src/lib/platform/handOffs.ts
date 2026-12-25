import { provideAddressShare, provideTabHandOff } from "@intentic/ui";
import { desktopApp } from "../../app/environments/desktop";
import { embedded, nativeShares, tellNative } from "../../app/environments/nativeApp";

const wayOut = (): ((url: string) => void) | undefined => {
    if (desktopApp() !== undefined) {
        return (url) => {
            window.open(url);
        };
    }
    // The Android app takes any address outside the editor out of its WebView, into a tab of the phone's browser over it
    // (WebClient.kt), so the page stays where it is.
    return embedded() ? (url) => globalThis.location.assign(url) : undefined;
};

/** Where an address leaves this page in a shell that is no browser: its way out for a finished one (the kit's heldTab.ts),
 *  and the phone's share sheet (shareAddress.ts). Called once at boot (main.ts). */
export const installHandOffs = (): void => {
    provideTabHandOff(wayOut());
    provideAddressShare(nativeShares() ? ({ url, title }) => void tellNative({ kind: `share`, url, title: title ?? `` }) : undefined);
};
