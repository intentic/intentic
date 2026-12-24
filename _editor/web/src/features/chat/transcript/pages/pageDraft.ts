/**
 * What a draft's frame is written next, of a page streaming in: everything after `written`, up to a tag whose name is
 * still arriving, which waits for the rest of it (cut between two stretches, it would pass unread here). The frame's
 * policy governs what loads, not where the frame goes, so a refresh or a base is renamed into an element that does
 * nothing; no other `<meta>` means anything in a document already open.
 */
export const draftStretch = (html: string, written: number) => {
    const arriving = html.search(/<[a-z]*$/i);
    const until = arriving === -1 ? html.length : arriving;
    return { markup: html.slice(written, until).replace(/<(meta|base)\b/gi, `<intentic-inert-$1`), until };
};
