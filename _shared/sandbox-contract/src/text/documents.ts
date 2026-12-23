import type { RequestDocument, ToolCallContent } from "../events/requests.js";
import type { TranscriptRow, TranscriptTool } from "../events/transcript.js";
import { planParts } from "./title.js";
import { PLAN_DOCUMENTS_DIR } from "../state/workspace-state.js";
import { isLeftArtifact } from "./files/artifacts-dir.js";

// A document is a turn's output for a person to read, distinct from a file changed for the machine; only a whole-file
// write counts, an Edit's fragment stays a diff. Shared here so the daemon (parked-card logic) and the browser
// (tool-card rendering) can't drift on what counts as one.

// Markdown only: the chat's prose pipeline renders it; a .txt report is better left as a plain-text box.
const DOCUMENT_EXTENSIONS = [".md", ".markdown"];

export const isDocumentPath = (path: string): boolean => {
    const lower = path.toLowerCase();
    return DOCUMENT_EXTENSIONS.some((extension) => lower.endsWith(extension));
};

// A deliverable is a file a turn hands a person to open rather than read as code: an office document, a PDF, a web
// page. The daemon names the ones a command wrote on its card (agent/tools/produced-documents.ts) and the chat lists a
// turn's under its answer, so the two ask this one table. Markdown stays out: the chat already draws it as a document.
export type DeliverableKind = "docx" | "pptx" | "xlsx" | "pdf" | "html" | "odt" | "ods" | "odp" | "rtf";

const DELIVERABLE_BY_EXTENSION = new Map<string, DeliverableKind>([
    ["docx", "docx"],
    ["odt", "odt"],
    ["ods", "ods"],
    ["odp", "odp"],
    ["rtf", "rtf"],
    ["pptx", "pptx"],
    ["xlsx", "xlsx"],
    ["pdf", "pdf"],
    ["html", "html"],
    ["htm", "html"],
]);

// A path's extension in lower case; none for a dotfile or a name without one.
const extensionOf = (path: string): string => {
    const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
    const dot = name.lastIndexOf(".");
    return dot > 0 ? name.slice(dot + 1) : "";
};

// The kind of deliverable a path names by its extension, or undefined for any other file (a dotfile included).
export const deliverableKindOf = (path: string): DeliverableKind | undefined => DELIVERABLE_BY_EXTENSION.get(extensionOf(path));

// What a file an agent left in the artifacts folder is to a person. More counts there than in the code, where a Markdown
// file or a picture is a source like any other: a file in that folder was put there to be looked at. Scripts, logs and
// plain text stay out: they are what the work ran on and printed.
export type LeftKind = DeliverableKind | "markdown" | "table" | "picture" | "video" | "audio" | "archive" | "program";

const LEFT_BY_EXTENSION = new Map<string, LeftKind>([
    ...DELIVERABLE_BY_EXTENSION,
    ...["md", "markdown"].map((extension) => [extension, "markdown"] as const),
    ...["csv", "tsv"].map((extension) => [extension, "table"] as const),
    ...["png", "jpg", "jpeg", "webp", "gif", "avif", "svg"].map((extension) => [extension, "picture"] as const),
    ...["mp4", "webm", "mov", "mkv"].map((extension) => [extension, "video"] as const),
    ...["mp3", "wav", "m4a", "ogg", "flac"].map((extension) => [extension, "audio"] as const),
    ...["zip", "tgz", "gz", "xz", "7z", "tar"].map((extension) => [extension, "archive"] as const),
    ...["exe", "msi", "dmg", "deb", "rpm", "appimage", "apk"].map((extension) => [extension, "program"] as const),
]);

/** The kind of thing to open that a workspace path is, for a file an agent left in the artifacts folder; undefined for any other. */
export const leftKindOf = (path: string): LeftKind | undefined => (isLeftArtifact(path) ? LEFT_BY_EXTENSION.get(extensionOf(path)) : undefined);

// Every extension a deliverable is written with, for a reader that has to find the names in free text.
export const DELIVERABLE_EXTENSIONS = [...DELIVERABLE_BY_EXTENSION.keys()];

// Matched by directory, not name (a mint-fresh phrase like `map-of-this-wiggly-spring.md` carries no signal). The
// directory is declared in workspace-state.ts, the one exception to its lock.
export const isPlanDocumentPath = (path: string): boolean => path.startsWith(`${PLAN_DOCUMENTS_DIR}/`);

// The opening heading (planParts) when there is one, else the file name; never the path, which is the CLI's mint and
// tells the reader nothing.
export const documentTitle = (markdown: string, path: string): string => planParts(markdown).title ?? path.split("/").pop() ?? path;

// Reads the call's structured diff, not its result text: a Write's whole file already rides the frame as newText
// (capped, truncated flags it). Works even for a published transcript with no workspace behind it.
export const documentOf = (name: string, content: readonly ToolCallContent[] | undefined): RequestDocument | undefined => {
    if (name.toLowerCase() !== "write") {
        return undefined;
    }
    const diff = content?.find((entry) => entry.type === "diff" && isDocumentPath(entry.path));
    if (diff === undefined || diff.type !== "diff") {
        return undefined;
    }
    return {
        path: diff.path,
        title: documentTitle(diff.newText, diff.path),
        markdown: diff.newText,
        ...(diff.truncated === true ? { truncated: true } : {}),
        ...(isPlanDocumentPath(diff.path) ? { plan: true } : {}),
    };
};

// The deliverables a conversation's calls recorded writing, across its whole transcript, in the order first written;
// one a later call deleted is gone. The rule the chat's document chips follow per turn (the editor's deliverables.ts):
// an edit's locations and diffs, a settled command's locations (what the daemon found it wrote), a delete's locations.
// Recorded writes only, never a path named in prose or a command's text, since the daemon serves these paths' bytes
// to the conversation's owner on the strength of this list (conversations/produced-files.ts).
export const producedDocumentPaths = (rows: readonly TranscriptRow[]): string[] => {
    const paths = new Set<string>();
    for (const row of rows) {
        for (const { path, deleted } of row.role === "assistant" ? recordedWrites(row.tools ?? []) : []) {
            if (deleted) {
                paths.delete(path);
            } else {
                paths.add(path);
            }
        }
    }
    return [...paths];
};

// What one settled call wrote or deleted, by name (a leading `./` folded away); a failed edit wrote nothing, a failed
// command still wrote what the daemon found it wrote.
const writesOf = (tool: TranscriptTool): readonly { readonly path: string; readonly deleted: boolean }[] => {
    const settled = tool.status === "completed" || (tool.category === "execute" && tool.status === "failed");
    if (!settled || (tool.category !== "edit" && tool.category !== "execute" && tool.category !== "delete")) {
        return [];
    }
    const diffed = tool.category === "edit" ? (tool.content ?? []).flatMap((entry) => (entry.type === "diff" ? [entry.path] : [])) : [];
    return [...(tool.locations ?? []).map(({ path }) => path), ...diffed].map((name) => ({
        path: name.startsWith("./") ? name.slice(2) : name,
        deleted: tool.category === "delete",
    }));
};

// Depth first, a delegation's own calls right after the card that started them; deliverables only.
const recordedWrites = (tools: readonly TranscriptTool[]): { readonly path: string; readonly deleted: boolean }[] =>
    tools.flatMap((tool) => [...writesOf(tool).filter(({ path }) => deliverableKindOf(path) !== undefined), ...recordedWrites(tool.children ?? [])]);
