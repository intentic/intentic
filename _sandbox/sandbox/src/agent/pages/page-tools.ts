import { undefinedIfMissing } from "@intentic/base/errors";
import { dirname, isAbsolute, resolve } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type Page, PAGE_MAX_HEIGHT, PAGE_MIN_HEIGHT, PAGE_TITLE_MAX, PAGE_VALUE_MAX } from "@intentic/sandbox-contract/events/requests";
import { PAGE_LAYOUT_GUIDE, PAGE_MEDIA_REFS, PAGE_THEME_GUIDE } from "@intentic/sandbox-contract/text/pages";
import { toolAnnotations } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import { sdk } from "../../engines/claude-sdk.js";
import type { ParkedCards } from "../../conversations/actor/parked-cards.js";
import { inWorktree, type WorktreeMapping } from "../../workload/worktree-paths.js";
import { withRegularFile } from "../../store/plain-files/regular-file.js";
import { carryPage, type CarriedPage, PAGE_CDN_HOSTS } from "./page-assets.js";
import { checkPage, type PageCheck } from "./page-check.js";
import { showDocumentTool } from "./document-tools.js";
import { ASK_PAGE_TOOL, SHOW_PAGE_TOOL } from "./page-names.js";
import { PageNotFoundError, publishPage } from "./page-store.js";
import { insideRel } from "@intentic/base/contained";
import type { FileRefusal } from "../../roles/role-scope.js";
import { isChatMedia } from "../../browser/cast/media-shelf.js";

// The agent's way to answer with a page rather than prose: `show_page` draws one inline in the chat, `ask_page` draws one
// as a card and waits for what the page sends back. Both read the page (written inline, or a file the agent built),
// carry everything it names inside it, optionally lay it out headless first so the agent sees what the reader will, and
// file it under the conversation's records (page-store.ts). Mounted on the `ui` server beside `ask`, where the turn's
// event stream and its parked cards already are.

// A page longer than this is a document, not a reply: it should be a file the agent shows by path.
const MAX_INLINE_CHARS = 1_000_000;

const CDN_LIST = [...PAGE_CDN_HOSTS].join(", ");
const PAGE_RULES = `Accepts one HTML document as html or path. Files it references and libraries from ${CDN_LIST} are carried into the page; other network resources do not load. Video and audio stream from files in the workspace or this checkout; /tmp media cannot stream. Overwriting a media file invalidates its existing page reference. ${PAGE_LAYOUT_GUIDE} ${PAGE_THEME_GUIDE}`;

const CHECK_RULE =
    "`check: true` renders a preview at chat width and returns its picture and console. A checked page whose scripts throw is refused.";

const SHOW_DESCRIPTION = `Show an HTML page inline in chat. ${PAGE_RULES} ${CHECK_RULE} In the page, window.intentic.send(text) sends a chat message as the user after their own click.`;

const ASK_DESCRIPTION =
    "Show an HTML page as a question card and wait for a JSON value submitted by `window.intentic.submit(value)` after the user’s click. Accepts the same HTML, media, theme and preview options as show_page. Dismissal returns no value.";

const pageShape = {
    title: z.string().min(1).max(PAGE_TITLE_MAX).describe("A short name for the page."),
    html: z.string().min(1).max(MAX_INLINE_CHARS).optional().describe("The whole page."),
    path: z.string().min(1).optional().describe("Instead of `html`: an HTML file, shown as it is now."),
    height: z
        .number()
        .int()
        .min(PAGE_MIN_HEIGHT)
        .max(PAGE_MAX_HEIGHT)
        .optional()
        .describe("The frame's most height in pixels before the page scrolls; left out, it fits."),
    check: z.boolean().optional().describe("Lay it out headless first and get back a picture and its console."),
};

type PageArgs = {
    readonly title: string;
    readonly html?: string | undefined;
    readonly path?: string | undefined;
    readonly height?: number | undefined;
    readonly check?: boolean | undefined;
};

export interface PageToolsDeps {
    // Where pages are filed (the daemon's own view of the workspace).
    readonly workspaceRoot: string;
    // The turn's working folder as the agent sees it, which a relative `path` is read from.
    readonly cwd: string;
    // How the agent's paths map to the daemon's, for an isolated turn.
    readonly placement?: WorktreeMapping | undefined;
    readonly conversationId?: string | undefined;
    readonly push: (event: AgentEvent) => void;
    readonly cards: Pick<ParkedCards, "create">;
    readonly signal: AbortSignal;
    // What follows an answer the agent then acts on (the ask tool's rebase), so both cards keep one rule.
    readonly answered?: (answered: boolean) => Promise<void>;
    // The key file a page's media manifest is signed under (page-media.ts `pageMediaKeyPath`).
    readonly mediaKey: string;
    // Why the turn's role may not read a file, asked of every file a page is made from; absent where it may read them all.
    readonly refusal?: FileRefusal | undefined;
}

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
const text = (value: string): Content => ({ type: "text", text: value });

/** A file the agent names to show what is in it: its text as it is now, and the folder its own references are read from. */
export const readShownFile = async (
    path: string,
    deps: Pick<PageToolsDeps, "cwd" | "placement" | "refusal">,
): Promise<{ readonly text: string; readonly baseDir: string; readonly agentPath: string } | { readonly refused: string }> => {
    const agentPath = isAbsolute(path) ? path : resolve(deps.cwd, path);
    const withheld = await deps.refusal?.(agentPath);
    if (withheld !== undefined) {
        return { refused: withheld };
    }
    const file = inWorktree(agentPath, deps.placement);
    // Its type, its size and its text asked of one descriptor, so a name swapped in between cannot pass the checks for
    // another file.
    const read = await withRegularFile(file, {}, async (handle, info) =>
        info.size > MAX_INLINE_CHARS * 2 ? { tooLarge: info.size } : { text: await handle.readFile("utf8") },
    ).catch(undefinedIfMissing);
    if (read === undefined) {
        return { refused: `There is no file at ${path}.` };
    }
    if ("tooLarge" in read) {
        return { refused: `${path} is ${Math.round(read.tooLarge / 1024)} KB, too large to show as a page.` };
    }
    return { text: read.text, baseDir: dirname(file), agentPath };
};

// The page's markup and where its relative references are read from, as the agent named it.
const sourceOf = async (args: PageArgs, deps: PageToolsDeps): Promise<{ html: string; baseDir: string; source?: string } | { refused: string }> => {
    if ((args.html === undefined) === (args.path === undefined)) {
        return { refused: "Give the page either as `html` or as a `path` to an HTML file, exactly one of the two." };
    }
    const agentRoot = deps.placement?.root ?? deps.workspaceRoot;
    if (args.html !== undefined) {
        return { html: args.html, baseDir: inWorktree(deps.cwd, deps.placement) };
    }
    const read = await readShownFile(args.path!, deps);
    if ("refused" in read) {
        return read;
    }
    const source = insideRel(agentRoot, read.agentPath);
    return { html: read.text, baseDir: read.baseDir, ...(source === undefined ? {} : { source }) };
};

/** Whether the turn's role keeps a file from the page that names it; absent where it keeps none. */
export const withheldFrom = ({
    workspaceRoot,
    refusal,
}: Pick<PageToolsDeps, "workspaceRoot" | "refusal">): ((file: string) => Promise<boolean>) | undefined =>
    refusal === undefined ? undefined : async (file) => (await refusal(file)) !== undefined && !(await isChatMedia(workspaceRoot, file));

// What carrying left out, said so the agent fixes it now rather than the reader finding a hole.
export const carriedNotes = (carried: CarriedPage): string[] => [
    ...(carried.fetched.length === 0 ? [] : [`Carried in from the CDN: ${carried.fetched.join(", ")}.`]),
    ...(carried.mediaNamed.length === 0
        ? []
        : [
              `Streamed to the reader's player from disk, not carried into the page: ${carried.mediaNamed.join(", ")}. Each plays ` +
                  "while the file stays exactly as it is now; overwrite or delete one and it stops playing in this page.",
          ]),
    ...(carried.mediaRefused.length === 0
        ? []
        : [
              `Video and audio that will NOT play: ${carried.mediaRefused.map((refused) => `${refused.ref} (${refused.reason})`).join("; ")}. ` +
                  "Streaming media must be in the workspace or this checkout (for example .intentic/records/artifacts/); /tmp cannot be streamed.",
          ]),
    ...(carried.missing.length === 0 ? [] : [`Not found or not readable, so missing from the page: ${carried.missing.join(", ")}.`]),
    ...(carried.leftOut.length === 0
        ? []
        : [`Left out, and will not load in the chat: ${carried.leftOut.join(", ")}. Only ${CDN_LIST} are fetched.`]),
];

const checkNotes = (check: PageCheck): string[] => [
    `Laid out at ${check.width}px wide: ${check.contentHeight}px tall${check.contentHeight > check.capturedHeight ? ` (the picture shows the top ${check.capturedHeight}px)` : ""}.`,
    ...(check.contentHeight < 24 ? ["The rendered page is almost empty."] : []),
    ...(check.overflowX > 0 ? [`The page extends ${check.overflowX}px beyond the frame horizontally.`] : []),
    ...(check.followsFrame
        ? [
              "Its height follows its frame's rather than its content's (100vh, or height:100% on html or body), so the chat cannot fit the frame to it.",
          ]
        : []),
    ...(check.errors.length === 0 ? [] : [`Uncaught errors:\n${check.errors.map((error) => `- ${error}`).join("\n")}`]),
    ...(check.messages.length === 0 ? [] : [`Console:\n${check.messages.map((message) => `- [${message.level}] ${message.text}`).join("\n")}`]),
];

// Read, carried, checked when asked, filed: the page, and what to tell the agent about it; or why it was not shown.
const preparePage = async (
    args: PageArgs,
    deps: PageToolsDeps,
    replaces: string | undefined,
): Promise<{ readonly page: Page; readonly notes: string[]; readonly picture?: Content } | { readonly refused: Content[] }> => {
    const source = await sourceOf(args, deps);
    if ("refused" in source) {
        return { refused: [text(source.refused)] };
    }
    // Media from the workspace and the turn's own checkout only: under the jail a turn's /tmp is its own, so the daemon's
    // /tmp holds nothing the agent rendered (page-media.ts). Pictures, read once here, still come from /tmp as well.
    const mediaRoots = [deps.workspaceRoot, ...(deps.placement === undefined ? [] : [deps.placement.worktree])];
    const carried = await carryPage(source.html, {
        baseDir: source.baseDir,
        roots: [...mediaRoots, "/tmp"],
        mediaRoots,
        mapPath: (path) => inWorktree(path, deps.placement),
        withheld: withheldFrom(deps),
    });
    const notes = carriedNotes(carried);
    let measured: number | undefined;
    let picture: Content | undefined;
    if (args.check === true) {
        // Its video and audio stay empty in the check: the sandbox's headless Chromium decodes no H.264 or AAC, so it could
        // not show a take playing anyway, and a reference it cannot load would only fill the console with refusals.
        const checked = await checkPage(carried.html.replace(PAGE_MEDIA_REFS, "data:,"), { cap: args.height });
        if (checked.ok) {
            measured = checked.check.contentHeight;
            picture = { type: "image", data: checked.check.png, mimeType: "image/png" };
            notes.push(...checkNotes(checked.check));
            if (checked.check.errors.length > 0) {
                return {
                    refused: [text(["The page was NOT shown: its scripts threw.", ...notes].join("\n\n")), picture],
                };
            }
        } else {
            notes.push(`Not checked: ${checked.reason}.`);
        }
    }
    try {
        const page = await publishPage({
            workspaceRoot: deps.workspaceRoot,
            conversationId: deps.conversationId,
            title: args.title,
            html: carried.html,
            media: carried.media,
            mediaKey: deps.mediaKey,
            height: args.height,
            measured,
            source: source.source,
            replaces,
        });
        return { page, notes, ...(picture === undefined ? {} : { picture }) };
    } catch (error) {
        if (error instanceof PageNotFoundError) {
            return { refused: [text(error.message)] };
        }
        throw error;
    }
};

const showPageTool = (deps: PageToolsDeps) =>
    sdk().tool(
        SHOW_PAGE_TOOL,
        SHOW_DESCRIPTION,
        {
            ...pageShape,
            replaces: z.string().min(1).optional().describe("The id of a page you showed, to draw this one in its place."),
        },
        async (args) => {
            const prepared = await preparePage(args, deps, args.replaces);
            if ("refused" in prepared) {
                return { content: prepared.refused, isError: true };
            }
            const { page, notes, picture } = prepared;
            deps.push({ kind: "page", page });
            const said = [
                `Shown to the user inline as "${page.title}" (page id "${page.id}"${page.revision === undefined ? "" : `, redraw ${page.revision}`}). ` +
                    "A subsequent show_page call replaces it with " +
                    `replaces: "${page.id}".`,
                ...notes,
            ];
            return { content: [text(said.join("\n\n")), ...(picture === undefined ? [] : [picture])] };
        },
        { annotations: toolAnnotations("read") },
    );

const askPageTool = (deps: PageToolsDeps) =>
    sdk().tool(
        ASK_PAGE_TOOL,
        ASK_DESCRIPTION,
        pageShape,
        async (args) => {
            const prepared = await preparePage(args, deps, undefined);
            if ("refused" in prepared) {
                return { content: prepared.refused, isError: true };
            }
            const { page, notes, picture } = prepared;
            // Named with its conversation, like the question card, so a dismissal reaches it.
            const { id, wait } = deps.cards.create("page_ask", { kind: "page_ask", requestId: "", cancelled: true }, deps.conversationId);
            deps.push({ kind: "page_ask", requestId: id, page });
            const { reply, resolved } = await wait(deps.signal);
            // The answer belongs in the frame log too: a replayed transcript freezes the card with it.
            deps.push(resolved);
            const answered = reply.cancelled !== true && reply.value !== undefined;
            await deps.answered?.(answered);
            const value = reply.value === undefined ? undefined : reply.value.slice(0, PAGE_VALUE_MAX);
            const said = answered
                ? `The user answered on the page "${page.title}":\n${value}`
                : `The user dismissed the page "${page.title}" without answering.`;
            return { content: [text([said, ...notes].join("\n\n")), ...(picture === undefined ? [] : [picture])] };
        },
        // The answer changes the conversation's tree (deps.answered), so the call must not run beside reads.
        { annotations: toolAnnotations("write") },
    );

// The tools, for the `ui` server's list.
export const pageTools = (deps: PageToolsDeps) => [showPageTool(deps), showDocumentTool(deps), askPageTool(deps)];
