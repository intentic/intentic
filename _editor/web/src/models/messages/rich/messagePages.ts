import { deliverableKindOf } from "@intentic/sandbox-contract/text/documents";
import { pageHead, type PageTheme, SEALED_PAGE_POLICY, sizedFirst } from "@intentic/sandbox-contract/text/pages";
import { type AssetLoader, buildPreviewDocument } from "../../workspace/viewers/htmlDocument";

// A PAGE A MESSAGE CARRIES. A web page among a message's files is offered as a page to open in the conversation, the way
// an agent's own page is drawn in its chat: a chart, a report, a mock-up, read where it was sent. Nothing about the
// message says so on the wire: it is a file like any other, so a sandbox that knows nothing of this still downloads it.
// What is another sandbox's stays sealed harder than an agent's own page: it runs only once the reader opens it, in a
// frame with no network and an opaque origin (the seal every page here wears), and of everything a page may ask of the
// chat around it only its height and a link to follow are heard (MessagePage.vue).

/** The largest file drawn as a page: past it the document, held whole as one string, is a download. */
export const PAGE_FILE_MAX = 4 * 1024 * 1024;

/** Whether a message's file is a web page this window draws. */
export const isPageFile = (file: { readonly name: string; readonly size: number }): boolean =>
    deliverableKindOf(file.name) === `html` && file.size <= PAGE_FILE_MAX;

/**
 * The files of a message that open as pages here: those of one sent from here, and those of one received from a contact
 * this sandbox has accepted and whose key it trusts (`trusted`). From anyone else a page is a file to download.
 */
export const pagesOf = <File extends { readonly name: string; readonly size: number }>(
    message: { readonly direction: `in` | `out`; readonly attachments: readonly File[] },
    trusted: boolean,
): File[] => (message.direction === `out` || trusted ? message.attachments.filter(isPageFile) : []);

// Room around the page inside its box, where the chat's own frame bleeds past its column instead (pageDocument.ts).
const INSET = `<style id="intentic-inset">:root{padding:12px}</style>`;

/**
 * The page as one sealed document for a frame's `srcdoc`, wearing the editor's theme on a background of its own. `load`
 * reads a file the page names beside itself, which is another of the message's files or nothing.
 */
export const buildMessagePage = async (source: string, name: string, load: AssetLoader, theme: PageTheme): Promise<string> => {
    const built = await buildPreviewDocument(source, name, load, pageHead(theme, { canvas: true }) + INSET, SEALED_PAGE_POLICY);
    return sizedFirst(built.html);
};
