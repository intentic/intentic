import type { CopyItemKind } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import type { CopyListing, ListedItem, PackedItem, Placed, Placing } from "../../kind.js";

/** The apps of one origin, which the `app` kind is made of (app-kind.ts): each knows its own items by their id. */
export interface AppFamily {
    readonly owns: (id: string) => boolean;
    readonly list: (listing: CopyListing) => Promise<readonly ListedItem[]>;
    readonly measure: (id: string, listing: CopyListing) => Promise<Pick<ListedItem, "bytes" | "fingerprint" | "changedAt">>;
    // `scratch` is a folder of this pack's own, which goes when it is let go of.
    readonly pack: (
        id: string,
        options: { readonly credentials: boolean; readonly scratch: string; readonly signal: AbortSignal },
    ) => Promise<PackedItem>;
    // The kinds this item is placed after, off its document (`CopyKind.after`); absent, none.
    readonly after?: (document: unknown) => Promise<readonly CopyItemKind[]>;
    readonly place: (placing: Placing) => Promise<Placed>;
    readonly undo: (id: string, undo: unknown) => Promise<void>;
}

/** An undo tells nobody how it goes, and is never cut short. */
export const UNTOLD: Pick<Placing, "say" | "signal"> = { say: () => undefined, signal: new AbortController().signal };
