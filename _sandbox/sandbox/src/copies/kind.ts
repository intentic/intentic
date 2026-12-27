import type { CopyItem, CopyItemKind, CopyJobItem } from "@intentic/sandbox-contract/schemas/sandbox-copies";

// ONE KIND OF THING THAT CAN BE COPIED BETWEEN SANDBOXES (sandbox-contract schemas/sandbox-copies.ts), as an adapter over
// the store that owns it. The same adapter runs at both ends: it lists on each side, the source packs, the target places.
// Everything between (the offer, the session, sealing, staging, resuming, progress, the job on disk) is the engine's
// (engine/), which knows no kind by name. A kind never talks to the other sandbox, and the engine never writes a store.

/** An item as one side lists it. The engine compares two of these by `id` and `fingerprint`, and says the item's state. */
export type ListedItem = Pick<CopyItem, "id" | "label" | "credentials"> &
    Partial<Pick<CopyItem, "detail" | "mark" | "bytes" | "changedAt" | "signInAgain" | "expandable" | "buildSteps">> & {
        // Equal on both sides exactly when copying would change nothing. Made with `CopyListing.fingerprint`, so it says
        // nothing about a secret to whoever reads it. Absent while it takes measuring (`measure`).
        readonly fingerprint?: string;
        // It is listed and cannot go, in words.
        readonly blocked?: string;
        // `false` keeps it out of "Everything".
        readonly recommended?: boolean;
        // Added to rather than replaced: digests of its parts. The state is "same" when the side copied to has every part of the other.
        readonly parts?: readonly string[];
        // On the side copied to: it is here and cannot be replaced now, in words.
        readonly held?: string;
    };

export interface CopyListing {
    // A keyed digest under this offer's own salt, the same at both ends and worthless anywhere else.
    readonly fingerprint: (...parts: readonly (string | Uint8Array)[]) => string;
    readonly signal: AbortSignal;
}

/** Files that travel with an item, read where they are. */
export interface PackedTree {
    // The kind's own name for it, by which `place` finds it: "worktree", "git", "config".
    readonly name: string;
    // A folder or one file, absolute.
    readonly from: string;
    // The volume it will land on, so what is staged there is moved into place rather than written twice.
    readonly onto: "workspace" | "history";
    // Left out, a folder with everything below it. `path` is relative to `from`, forward slashes.
    readonly skip?: (path: string, isDirectory: boolean) => boolean | Promise<boolean>;
}

export interface PackedItem {
    // What the kind says to itself at the other end, as JSON; `place` reads it with a schema and refuses what it does not know.
    readonly document: unknown;
    readonly trees: readonly PackedTree[];
    // Called once everything was read, or the copy was given up: a snapshot made for it goes.
    readonly release?: () => Promise<void>;
}

export interface Placing {
    readonly id: string;
    readonly document: unknown;
    // Where a tree was staged, whole and checked: move it from there. Undefined when the item brought none by that name, or
    // when a run before a crash already moved it.
    readonly tree: (name: string) => string | undefined;
    readonly credentials: boolean;
    // A folder on the workspace or history volume to keep what is replaced in, for `undo`; the engine deletes it when the
    // copy is put away.
    readonly keep: (volume: "workspace" | "history") => Promise<string>;
    readonly say: (now: { readonly detail?: string; readonly progress?: CopyJobItem["progress"] }) => void;
    // It was picked as `changed`: somebody said yes to replacing what is here. Without it, what is here came since.
    readonly replaces?: boolean;
    // The plan said it brings steps to the image when it was picked. Without it, nobody here said yes to any it holds.
    readonly buildSteps?: boolean;
    readonly signal: AbortSignal;
}

export interface Placed {
    // What `undo` needs, as JSON; absent when it cannot be put back.
    readonly undo?: unknown;
    readonly next?: CopyJobItem["next"];
    readonly app?: CopyJobItem["app"];
}

export interface CopyKind {
    readonly kind: CopyItemKind;
    // Everything of this kind here, at once: nothing slower than reading a store or one folder. Sizes and fingerprints that
    // need a walk are left to `measure`.
    readonly list: (listing: CopyListing) => Promise<readonly ListedItem[]>;
    readonly measure?: (id: string, listing: CopyListing) => Promise<Pick<ListedItem, "bytes" | "fingerprint" | "changedAt" | "parts">>;
    readonly children?: (id: string, listing: CopyListing) => Promise<readonly ListedItem[]>;
    // An error's message is what the person reads, here and in `place` and `undo`: plain words, and never a secret in them.
    readonly pack: (id: string, options: { readonly credentials: boolean; readonly signal: AbortSignal }) => Promise<PackedItem>;
    // An item that holds credentials can still go without them: `pack` is then asked with `credentials: false`. Absent, such
    // an item stays when credentials do.
    readonly withoutCredentials?: true;
    // Puts it in place. Run again after a crash, so it must end the same however far it got before. When `signal` ends it,
    // it either finishes or puts back what it did before it throws.
    readonly place: (placing: Placing) => Promise<Placed>;
    readonly undo?: (id: string, undo: unknown) => Promise<void>;
    // Items of a kind placed one after another (they share a file or a package manager), or side by side.
    readonly oneAtATime?: boolean;
    // Nothing of another kind is needed first, and none waits for it: placed as soon as it is here.
    readonly independent?: true;
    // Kinds before this one whose items in the same job must have ended before this item is placed, `independent` ones too:
    // what they do at their end would undo it. Asked once its document is here.
    readonly after?: (id: string, document: unknown) => readonly CopyItemKind[] | Promise<readonly CopyItemKind[]>;
    // Once after the items of this kind in a job: what several of them share is brought in step once (an overlay composed).
    readonly settle?: () => Promise<void>;
}
