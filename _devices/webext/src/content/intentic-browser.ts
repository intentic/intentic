// Passwords in Intentic Browser's own pages: the extension's script over the browser's link, built by the desktop app
// (_editor/desktop-app/vite.page.config.ts) into the one file it runs on each page.
// oxlint-disable-next-line import/no-unassigned-import -- a content script: it runs as it is loaded, the link first
import "./intentic-browser-link.js";
// oxlint-disable-next-line import/no-unassigned-import -- as above
import "./password-capture.js";
