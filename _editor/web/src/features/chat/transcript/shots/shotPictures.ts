import type { ShotLook } from "./shotLook";

// Where the strips and the viewer read a conversation's pictures: the sandbox's renditions of the files in its checkout
// for a live chat (checkoutPictures.ts), the copies beside it for a published one.
export interface ShotPictures {
    // One picture at the size it is drawn: cut for a tile, whole for the stage, or the file itself. Undefined while it is on its
    // way; a `url` of undefined is the last word that there is nothing to draw.
    readonly picture: (path: string, size: `strip` | `view` | `original`) => { readonly url: string | undefined } | undefined;
    // What its pixels say about it (shotLook.ts), undefined while that is being read.
    readonly look: (path: string) => ShotLook | undefined;
    readonly download: (path: string) => void;
    // What a picture is called, where that is not its file's own name (shots.ts shotName).
    readonly called?: (path: string) => string;
    // A later call showed this path again, so what was drawn of it is the picture before. Absent where nothing is taken anew.
    readonly forget?: (path: string) => void;
    // Every path shown so far, for the prose to name one bare and still link to it. Absent where it links to none.
    readonly name?: (paths: Iterable<string>) => void;
}
