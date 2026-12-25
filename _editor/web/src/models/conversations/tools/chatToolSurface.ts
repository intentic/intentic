import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { MarkdownDecorator } from "@intentic/ui/markdown";
import { inject, type InjectionKey } from "vue";
import type { ViewScope } from "../../../app/workspaceScope";

// What a card can reach beyond itself, injected rather than imported, so a published conversation renders the
// same card with nothing to click instead of a second copy. Absent capabilities offer nothing; they never throw.
export interface ChatSurface {
    // The conversation whose recorded documents a document chip downloads and prints, through the daemon's route
    // that serves only those (GET /agents/{id}/documents/raw), and the sandbox it lives on. Absent where the card cannot
    // reach that conversation (a published page): its chips then offer neither.
    readonly resultConversation?: () => string;
    readonly resultBox?: () => string | undefined;
    // Whether a document chip opens its document over the chat rather than through `openFile`: a guest has no Files to
    // open one in. Absent reads as no.
    readonly resultsInPlace?: () => boolean;
    // A workspace path as something an `<img>` can show, or undefined; not optional, every surface answers it.
    readonly imageUrl: (path: string) => string | undefined;
    // Open a workspace file, at a line where known; absent means paths render as text, not buttons.
    readonly openFile?: (path: string, line?: number) => void;
    // The copy of the workspace the conversation works in, for an app it showed (transcript/document/app) to read and write
    // in. Absent where its reader has no workspace (a published page), and there no app runs.
    readonly files?: () => ViewScope;
    // Put words in the conversation's composer for the reader to send (a review's Fix); never sends them. Absent where
    // there is no composer (a published page), which then offers nothing to write.
    readonly draftMessage?: (text: string) => void;
    // Where a review's Fix goes instead, for a fresh session on another conversation's work (freshSession.ts): that
    // conversation's composer, whose agent knows what the work is for. Undefined for any other chat, and once the origin
    // has left the fleet, when Fix falls back to this chat's own composer.
    readonly fixIn?: () => { readonly title: string; readonly draft: (text: string) => void } | undefined;
    // Show a call's picture in the conversation's viewer (ChatShotViewer); absent means a picture opens as a file.
    readonly viewPicture?: (toolId: string, path: string) => void;
    // Decorates a document's prose with workspace links; keeps the query client out of a published page's bundle.
    readonly decorate?: MarkdownDecorator;
    // The live shell behind a command card, and the door onto it; both or neither.
    readonly commandTerminal?: () => string | undefined;
    readonly watchTerminal?: (session: string) => void;
    // The live browser behind a browser card, on the same terms.
    readonly commandBrowser?: () => string | undefined;
    readonly watchBrowser?: (session: string) => void;
    // A delegation's own calls, for a card whose page carried their count instead of the calls themselves. Absent
    // wherever the transcript arrives whole (a published page), where there is nothing to fetch.
    readonly toolChildren?: (toolId: string) => Promise<TranscriptTool[]>;
    // The roster's record of a subagent a card started, by its own id: how it is doing now, which outlasts the turn that
    // started a spawned one. Undefined once the roster forgets it (settled, and past the newest it keeps) or where none
    // is reachable.
    readonly subagent?: (id: string) => SubagentSession | undefined;
    // Route to a spawned subagent's own conversation, by its id, which is the conversation's; a string, not RouterLink,
    // since the card may render with no router. An in-process one has no place of its own: its work is its card's.
    readonly conversationRoute?: (id: string) => string;
    // How a route is entered without a page load; present wherever `conversationRoute` is.
    readonly navigate?: (route: string) => void;
    // Shows the subagent a card started in the chat, whichever kind: a spawned one's own conversation, an in-process
    // one's transcript in the column of the conversation whose turn ran it. Absent where there is no chat to show it in.
    readonly openSubagent?: (subagent: { readonly id: string; readonly kind: SubagentSession["kind"] }) => void;
}

// Nothing to follow: no pictures, nothing clickable. Used by published pages and cards mounted outside the chat.
const INERT_SURFACE: ChatSurface = { imageUrl: () => undefined };

// `Symbol.for`: survives a hot reload of this module, so a surface mounted after one still finds its provider
// (useChat-view.ts has the incident).
export const CHAT_SURFACE: InjectionKey<ChatSurface> = Symbol.for(`intentic.chat-surface`);

export const useChatSurface = (): ChatSurface => inject(CHAT_SURFACE, INERT_SURFACE);
