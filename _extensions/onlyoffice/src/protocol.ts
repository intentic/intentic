// What the viewer and the browser engine's editor page say to each other across the frame boundary, by postMessage.
// The page runs on the listener's origin and the viewer on the app's; each side checks the other's window and origin
// before it reads a message, and this module only says what a message may look like. It is the viewer's (MIT); the
// page (editor/, AGPL) imports it, never the other way round.

export const CHANNEL = "intentic.onlyoffice";

// What the backend hands the editor page, as JSON inside the page it serves (#intentic-editor-config).
export interface EditorPageConfig {
    readonly title: string;
    readonly fileType: string;
    readonly documentType: "word" | "cell" | "slide";
    readonly mode: "edit" | "view";
    readonly theme: "light" | "dark";
    readonly lang: string;
    // Where the page reads and writes its document (the listener's /file route with the session token).
    readonly fileUrl: string;
    // The version of the file the page is served against, sent back with its first save.
    readonly version: string | undefined;
    // The editor's document key, minted per page load: the offline editor keeps a converted document under its key, so
    // one reused across loads could show bytes the file no longer holds.
    readonly key: string;
    // Whether an edit can be written back in the document's own format (x2t has no writer for the legacy binary ones).
    readonly saveable: boolean;
    // The app's origin, the only one the page posts to; undefined when the app did not say, and the page stays quiet.
    readonly parentOrigin: string | undefined;
    // Whether files dropped on the document are left to the browser, which opens them: in a tab of the desktop app's own.
    readonly leavesDroppedFiles?: boolean;
}

export const CONFIG_ELEMENT_ID = "intentic-editor-config";

// The page's global that turns on the presentation editor's Insert > Audio and Video buttons, which ONLYOFFICE offers
// only in its desktop app (a patch of the bundle reads it: src/server/bundle-pin.ts). The page sets it before the editor
// loads, for a presentation it can store media in, and answers those buttons itself.
export const MEDIA_INSERT_FLAG = "OO_MEDIA_INSERT";

// The presentations whose media x2t writes back: the OOXML ones. A legacy .ppt is never saved, and an OpenDocument one
// does not keep an embedded video.
export const MEDIA_FILE_TYPES: readonly string[] = ["pptx", "pptm", "potx"];

// The largest audio or video file the page embeds. Every save carries the media through x2t in this browser and blocks
// the editor while it does: a 190 MB video took 13 s to save and 10 s to open (measured, 2026-11-23).
export const MEDIA_LIMIT_MB = 200;

// Why a medium could not be added or played: larger than MEDIA_LIMIT_MB, a file this browser cannot decode (so neither
// a poster nor playback could come of it), or a medium in the document in a format this browser does not play.
export type MediaProblem = "too-large" | "unreadable" | "unplayable";

const MEDIA_PROBLEMS: readonly MediaProblem[] = ["too-large", "unreadable", "unplayable"];

// How a save whose file changed on disk meanwhile is settled: write over the change, write beside it, or drop the
// edits and load what is on disk now.
export type ConflictChoice = "overwrite" | "copy" | "reload";

// Page to viewer.
export type PageMessage =
    // The page's script runs and the editor is on its way, its document not open yet: the first thing a page says, and
    // what it says again after loading itself anew (a conflict settled by taking the file on disk).
    | { readonly channel: typeof CHANNEL; readonly type: "loading" }
    // The document is open in the editor.
    | { readonly channel: typeof CHANNEL; readonly type: "ready" }
    // Whether the editor holds edits the workspace file does not have yet.
    | { readonly channel: typeof CHANNEL; readonly type: "dirty"; readonly dirty: boolean }
    // What the editor held reached the workspace, at `path` (the document's own, or the copy a conflict chose).
    | { readonly channel: typeof CHANNEL; readonly type: "saved"; readonly path: string }
    | { readonly channel: typeof CHANNEL; readonly type: "save-failed"; readonly detail: string }
    // The file changed on disk since the editor loaded or last saved it; nothing was written, the owner decides.
    | { readonly channel: typeof CHANNEL; readonly type: "conflict" }
    | { readonly channel: typeof CHANNEL; readonly type: "open-failed"; readonly detail: string }
    // A medium the reader picked was not added, or one in the document cannot be played here.
    | { readonly channel: typeof CHANNEL; readonly type: "media-problem"; readonly problem: MediaProblem };

// Viewer to page.
export type ViewerMessage =
    // Write what the editor holds, if it holds anything unsaved: the viewer's call when the document is left.
    | { readonly channel: typeof CHANNEL; readonly type: "save" }
    // Say again where things stand (unsaved, a conflict waiting): an editor kept out of sight spoke to no viewer.
    | { readonly channel: typeof CHANNEL; readonly type: "sync" }
    | { readonly channel: typeof CHANNEL; readonly type: "resolve"; readonly choice: ConflictChoice };

const CONFLICT_CHOICES: readonly string[] = ["overwrite", "copy", "reload"] satisfies readonly ConflictChoice[];

// A message on this channel, its fields still to be checked; anything else (another sender's message) is undefined.
const record = (data: unknown): Record<string, unknown> | undefined => {
    if (typeof data !== "object" || data === null) {
        return undefined;
    }
    // SAFETY: a structured-clone payload that is an object; every field is checked before it is read as anything.
    const fields = data as Record<string, unknown>;
    return fields["channel"] === CHANNEL ? fields : undefined;
};

export const pageMessage = (data: unknown): PageMessage | undefined => {
    const message = record(data);
    switch (message?.["type"]) {
        case "loading":
        case "ready":
        case "conflict":
            return { channel: CHANNEL, type: message["type"] };
        case "dirty":
            return typeof message["dirty"] === "boolean" ? { channel: CHANNEL, type: "dirty", dirty: message["dirty"] } : undefined;
        case "saved":
            return typeof message["path"] === "string" ? { channel: CHANNEL, type: "saved", path: message["path"] } : undefined;
        case "save-failed":
        case "open-failed":
            return typeof message["detail"] === "string" ? { channel: CHANNEL, type: message["type"], detail: message["detail"] } : undefined;
        case "media-problem": {
            const problem = MEDIA_PROBLEMS.find((known) => known === message["problem"]);
            return problem === undefined ? undefined : { channel: CHANNEL, type: "media-problem", problem };
        }
        default:
            return undefined;
    }
};

export const viewerMessage = (data: unknown): ViewerMessage | undefined => {
    const message = record(data);
    if (message?.["type"] === "save" || message?.["type"] === "sync") {
        return { channel: CHANNEL, type: message["type"] };
    }
    const choice = message?.["choice"];
    if (message?.["type"] === "resolve" && typeof choice === "string" && CONFLICT_CHOICES.includes(choice)) {
        // SAFETY: `choice` was just found among the ConflictChoice values.
        return { channel: CHANNEL, type: "resolve", choice: choice as ConflictChoice };
    }
    return undefined;
};
