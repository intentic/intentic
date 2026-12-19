import { askAppShare } from "../share-links/shareLinkAsk";

/* SHARING AN APP: the one place every Share on an app goes through (an app's row in the Apps view). It opens the one
   Share dialog (`askAppShare`, models/share-links/shareLinkAsk.ts), which asks how: Live from this sandbox (its
   forwarded port or the address it already has) or a Snapshot. Which surface a Share on an app opens is decided here and
   nowhere else. */

export interface SharedApp {
    // What the app is called where it is listed.
    readonly title: string;
    // Its outside address, when it has one already (an app's preview).
    readonly url?: string | undefined;
    // The port its address comes from by forwarding, and the runner the port is on.
    readonly port?: number | undefined;
    readonly runner?: string | undefined;
}

// Whether the press is answered where it was made: never, since the dialog it opens says what happened.
export const shareApp = async (app: SharedApp, anchor?: HTMLElement): Promise<boolean> => {
    await askAppShare(app, anchor);
    return false;
};
