import { openBrowserWindow } from "@intentic/web/browser-window";
import { browserHost } from "../src/browser/browserHost";

// Intentic Browser in a window of its own (browser.html): handed the app's browser and nothing else of the app's, so it opens
// on this computer whether or not a folder, a sandbox or an account can be reached.

// A dev server in a browser has no app behind it, so its tabs are stood in for (devBrowser.ts), as devDesktop.ts does for
// a folder's window. Never in a build, and never inside the app itself.
if (import.meta.env.DEV && !(`__TAURI_INTERNALS__` in window)) {
    const { installDevBrowser } = await import(`./devBrowser`);
    installDevBrowser();
}

await openBrowserWindow(browserHost());
