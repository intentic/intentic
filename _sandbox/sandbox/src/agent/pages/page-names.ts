// The page tools' names, apart from the tools themselves, so the stream reading drafts and the permission gate can name
// them without loading what the tools carry (a browser, the store).

export const SHOW_PAGE_TOOL = "show_page";
export const ASK_PAGE_TOOL = "ask_page";

// The same reply as parts the reader's app draws, with no HTML in it (document-tools.ts).
export const SHOW_DOCUMENT_TOOL = "show_document";

// What each is called with by the model: mounted on the `ui` server beside `ask`.
export const DOCUMENT_TOOL_NAME = `mcp__ui__${SHOW_DOCUMENT_TOOL}`;
export const PAGE_TOOL_NAMES: ReadonlySet<string> = new Set([`mcp__ui__${SHOW_PAGE_TOOL}`, `mcp__ui__${ASK_PAGE_TOOL}`]);
