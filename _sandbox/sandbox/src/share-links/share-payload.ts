import { extname } from "node:path";
import { readRow } from "@intentic/sandbox-contract/events/arrivals/read-row";
import { withoutOrigin } from "@intentic/sandbox-contract/events/arrivals/sandbox-words";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { ShareDetail } from "@intentic/sandbox-contract/schemas/share";
import type { ToolCallContent } from "@intentic/sandbox-contract/events/requests";
import { maskCredentialMaterial } from "@intentic/sandbox-contract/policy/credential-material";
import { SHARE_FILES_DIR } from "@intentic/sandbox-contract/share-paths";
import { opt, present } from "../opt.js";
import { type Json, restoreStrings } from "../privacy/gateway/protocols/walk.js";

// Pure, synchronous reduction of a conversation to what a stranger may read: testable without a renderer doing file
// I/O. Four steps, in order:
// each row read as what it is (read-row.ts), so the page draws the sandbox's own words as the chat does, never as a person's
// detail (`messages` vs `everything`)
// picture paths rewritten to published copies, so the page never addresses the workspace
// redaction of every string that is left
// Dropped at both levels: `checkpointId` (meaningless off this machine), `notes` and interactive cards (no surface to
// draw them, unreadable JSON is worse than absent), what a turn cost, and who signed in to say it.

// The contract's credential masker, the vocabulary transcripts are masked with, and the one every file a link copies is
// sniffed with (public-files.ts rule 5). Its mask is visible (`***`) on
// purpose: a silently shortened line would read as the agent saying something odd.
export const redactSecrets = maskCredentialMaterial;

// What the page can draw; a path outside this set is never copied, so an image entry can't be used to publish an
// arbitrary file.
const PICTURE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg"]);

export const isPicture = (path: string): boolean => PICTURE_EXTS.has(extname(path).toLowerCase());

// One picture to copy: where it is in the workspace, and what it is called beside the page.
export interface SharePicture {
    readonly source: string;
    // Relative to the share's own directory (`files/2-screenshot.png`).
    readonly published: string;
}

// Workspace path → published name, minted once per distinct path. Numbered because two paths can share a basename; the
// basename itself is kept for readability, sanitized to the share id's alphabet, unless names may not leave (the privacy
// shield is on): then the number alone, and the extension of what the shield publishes, a JPEG or a PNG (privacy-shield.ts).
class Pictures {
    private readonly byPath = new Map<string, string>();

    constructor(private readonly keepNames: boolean) {}

    published(path: string): string | undefined {
        if (!isPicture(path)) {
            return undefined;
        }
        const already = this.byPath.get(path);
        if (already !== undefined) {
            return already;
        }
        const base = (path.split("/").pop() ?? "picture").toLowerCase().replace(/[^a-z0-9.-]+/g, "-");
        const number = this.byPath.size + 1;
        const published = this.keepNames
            ? `${SHARE_FILES_DIR}/${number}-${base}`
            : `${SHARE_FILES_DIR}/${number}${/\.jpe?g$/iu.test(path) ? ".jpg" : ".png"}`;
        this.byPath.set(path, published);
        return published;
    }

    all(): SharePicture[] {
        return [...this.byPath].map(([source, published]) => ({ source, published }));
    }
}

// A tool's output with its pictures repointed; an image entry naming a path we can't publish is dropped rather than left
// addressing the workspace.
const shareContent = (content: readonly ToolCallContent[], pictures: Pictures): ToolCallContent[] =>
    content.flatMap((entry): ToolCallContent[] => {
        if (entry.type !== "image") {
            return [entry];
        }
        const published = pictures.published(entry.path);
        return published === undefined ? [] : [{ type: "image", path: published }];
    });

// One tool call, recursively: a delegation's nested calls are part of the work it did.
const shareTool = (
    { id, name, category, status, target, description, locations, content, children, thinking, startedAt, endedAt }: TranscriptTool,
    pictures: Pictures,
): TranscriptTool => ({
    id,
    name,
    category,
    status,
    ...present({ target, description, locations, thinking, startedAt, endedAt }),
    ...opt("content", content && shareContent(content, pictures)),
    ...opt("children", children?.map((child) => shareTool(child, pictures))),
});

// One page an agent showed, to publish beside the shared conversation: its stored file, and its name beside the page.
export interface SharePage {
    readonly source: string;
    readonly published: string;
}

// Stored page path → published name, one per page drawing, numbered after the pictures' scheme.
class Pages {
    private readonly byPath = new Map<string, string>();

    published(path: string): string {
        const already = this.byPath.get(path);
        if (already !== undefined) {
            return already;
        }
        const published = `${SHARE_FILES_DIR}/page-${this.byPath.size + 1}.html`;
        this.byPath.set(path, published);
        return published;
    }

    all(): SharePage[] {
        return [...this.byPath].map(([source, published]) => ({ source, published }));
    }
}

export interface SharedTranscript {
    readonly messages: TranscriptRow[];
    readonly pictures: readonly SharePicture[];
    readonly pages: readonly SharePage[];
}

export interface ShareOptions {
    // Whether a published picture keeps its file's name; false while the privacy shield is on.
    readonly keepNames?: boolean;
}

// Why a share holds no message: the conversation has none yet, or none of the turns picked is still on record.
export const nothingToShare = (turns: readonly string[] | undefined): string =>
    turns === undefined ? "this conversation has nothing to share yet" : "none of the chosen turns is on record any more";

// What "messages only" keeps: what people asked and what the agent answered. A notice is neither, but for another
// sandbox's words, which are what its turn was asked; the rest is the machinery's account of itself, command lines and
// account names included.
const isMessage = (row: TranscriptRow): boolean => row.role !== "notice" || row.agentWords?.sandbox !== undefined;

// Whether a row still holds anything once its work, or what may not leave, is out of it.
const holdsAnything = ({ role, text, ...rest }: TranscriptRow): boolean =>
    role === "notice" || text !== "" || [rest.attachments, rest.page, rest.review, rest.thinking, rest.tools, rest.todos, rest.usage].some((held) => held !== undefined);

// Whose words a prompt is, where the sandbox composed it: that it did, and for what; never what in it spoke, nor who
// signed in to type one.
const composedOf = ({ errand, speaker }: TranscriptRow): Pick<TranscriptRow, "errand" | "speaker"> => ({
    ...opt("errand", errand),
    ...(speaker?.kind === "sandbox" ? { speaker: { kind: "sandbox" } } : {}),
});

// The agent's work on a row, beside what it said: its thinking, its calls and its list, how long the turn took, and what
// each of the sandbox's notices says it is. None of what a notice offers to do about it, which nothing here could take up.
const workOf = (row: TranscriptRow, pictures: Pictures): Partial<TranscriptRow> => ({
    ...present({
        thinking: row.thinking,
        todos: row.todos,
        noticeCode: row.noticeCode,
        agentNotice: row.agentNotice,
        backgroundJob: row.backgroundJob,
        jobNews: row.jobNews,
        childNews: row.childNews,
        watchWake: row.watchWake,
    }),
    ...opt("tools", row.tools?.map((tool) => shareTool(tool, pictures))),
    ...opt("usage", row.usage?.durationMs === undefined ? undefined : { durationMs: row.usage.durationMs }),
});

export const shareTranscript = (messages: readonly TranscriptRow[], detail: ShareDetail, { keepNames = true }: ShareOptions = {}): SharedTranscript => {
    const pictures = new Pictures(keepNames);
    const pages = new Pages();
    // A page is part of what the agent said, so it rides both levels; a page it later redrew is left out, as the chat folds
    // it away. Not while the privacy shield is on: a page's markup is not a picture the shield can paint over.
    const pageOf = ({ page }: TranscriptRow): TranscriptRow["page"] =>
        page === undefined || page.superseded === true || !keepNames
            ? undefined
            : { id: page.id, title: page.title, path: pages.published(page.path), ...present({ measured: page.measured, height: page.height }) };
    const shareRow = (message: TranscriptRow): TranscriptRow => {
        // Attachments ride both levels, part of the prompt; unpublishable ones drop rather than becoming dead links.
        const attachments = (message.attachments ?? []).flatMap((path) => pictures.published(path) ?? []);
        const said: TranscriptRow = {
            role: message.role,
            text: message.text,
            ...present({ sentAt: message.sentAt, openedAt: message.openedAt, saidAt: message.saidAt }),
            ...composedOf(message),
            ...opt("agentWords", message.agentWords && withoutOrigin(message.agentWords)),
            // Placed rows keep their mark; a share is a human audience, the only one the flag exists for.
            ...(message.placed === true ? { placed: true } : {}),
            ...(attachments.length === 0 ? {} : { attachments }),
            ...opt("page", pageOf(message)),
            // A review's findings are what the agent said too, and nothing the prose repeats: they ride both levels; a report
            // it later re-made is left out, as the chat folds it away.
            ...opt("review", message.review?.superseded === true ? undefined : message.review),
        };
        return detail === "messages" ? said : { ...said, ...workOf(message, pictures) };
    };
    const shared = messages
        .map(readRow)
        .filter((row) => detail === "everything" || isMessage(row))
        .map(shareRow)
        .filter(holdsAnything);
    // SAFETY: rows are plain JSON, and restoreStrings answers the shape it was given, only its strings changed.
    return { messages: restoreStrings(shared as unknown as Json, redactSecrets) as unknown as TranscriptRow[], pictures: pictures.all(), pages: pages.all() };
};
