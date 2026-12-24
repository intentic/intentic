// Where a conversation shared as a page before 1.470.0 lives inside the outbox (the daemon's share-old-pages.ts makes each
// a shared link), and what a shared conversation calls its pictures.
// public/conversations/_viewer/ - the page's built assets, shared by every page
// public/conversations/<id>/ - index.html plus a files/ directory for its pictures

// Top-level folder inside `public/`; reads as itself in the address bar, a string people paste to each other.
export const SHARE_DIR = "conversations";

// The one copy of the page's assets; underscored to sort away from the pages, reading as machinery.
export const SHARE_VIEWER_DIR = "_viewer";

// Where a shared conversation's pictures sit beside it; also the prefix every rewritten image path carries.
export const SHARE_FILES_DIR = "files";

// The shape a page's id must have before joining it onto a path, same as transcript-record.ts's FILE_ID.
export const SHARE_ID = /^[a-z0-9][a-z0-9-]{0,95}$/;
