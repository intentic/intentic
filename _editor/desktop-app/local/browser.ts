import { openBrowserWindow } from "@intentic/web/browser-window";
import { browserHost } from "../src/browser/browserHost";
import { registerDesktopCatalog } from "../src/i18n";

// Intentic Browser in a window of its own (browser.html): handed the app's browser and nothing else of the app's, so it opens
// on this computer whether or not a folder, a sandbox or an account can be reached.

// A dev server in a browser has no app behind it, so its tabs are stood in for (devBrowser.ts), as devDesktop.ts does for
// a folder's window. Never in a build, and never inside the app itself.
if (import.meta.env.DEV && !(`__TAURI_INTERNALS__` in window)) {
    const { installDevBrowser } = await import(`./devBrowser`);
    installDevBrowser();
}

// The words of the system's panels, which open under the signs of the strip on Intentic OS (src/systemPanel).
await registerDesktopCatalog();
await openBrowserWindow(browserHost());
