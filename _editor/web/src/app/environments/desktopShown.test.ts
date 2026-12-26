import { freshImport } from "@intentic/testing/bun";
import { DESKTOP_APP, desktopPages } from "../../testing/desktopPages";

// The link the app's folder setup waits on before it calls a folder ready (desktopShown.ts).
const page = desktopPages();
const load = (): Promise<typeof import("./desktopShown")> => freshImport<typeof import("./desktopShown")>("./desktopShown", import.meta.url);

test(`the page says once which sandbox it shows, and again when it comes to show another; outside the app, nothing`, async () => {
    const { announceWorkspaceShown } = await load();
    const browser = page();
    announceWorkspaceShown(`box`);
    expect(browser()).toEqual([]);

    const links = page({ __INTENTIC_DESKTOP__: DESKTOP_APP });
    for (const id of [`box`, `box`, `other`]) {
        announceWorkspaceShown(id);
    }
    expect(links()).toEqual([`intentic://window?do=shown&sandbox=box`, `intentic://window?do=shown&sandbox=other`]);
});
