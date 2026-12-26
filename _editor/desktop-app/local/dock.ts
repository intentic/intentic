import { openDock } from "@intentic/web/dock-window";
import { dockHost } from "../src/dock/dockHost";

// The dock along the bottom of Intentic OS's screen (dock.html): handed what the app keeps of it and nothing else.

// On a dev server in a browser nothing keeps one, so it is stood in for (devDock.ts), as devBrowser.ts does for the browser.
if (import.meta.env.DEV && !(`__TAURI_INTERNALS__` in window)) {
    const { installDevDock } = await import(`./devDock`);
    installDevDock();
}

await openDock(dockHost());
