import { freshImport } from "@intentic/testing/bun";
import { DESKTOP_APP, desktopPages } from "../../../testing/desktopPages";
import type { DesktopSandboxApp } from "./desktopApps";
import type { DesktopPresence } from "./desktopPresence";

// What the workspace tells the app about the account's sandboxes: how each stands, the apps of the pinned ones, and the
// folders of the one its PC came with.
const page = desktopPages();
const load = async () => ({
    ...(await freshImport<typeof import("./desktopPresence")>("./desktopPresence", import.meta.url)),
    ...(await freshImport<typeof import("./desktopApps")>("./desktopApps", import.meta.url)),
    ...(await freshImport<typeof import("./desktopFolders")>("./desktopFolders", import.meta.url)),
});
const list = (link: string): unknown => JSON.parse(new URL(link).searchParams.get(`list`) ?? ``);

const ROWS: readonly DesktopPresence[] = [
    { id: `a`, presence: `working`, needsYou: 2, working: 1 },
    { id: `b`, presence: `asleep`, needsYou: undefined, working: undefined },
];
const GIMP: DesktopSandboxApp = { key: `debian:gimp`, name: `GIMP`, mark: { color: `#5c5543` }, running: true };

test("the app is told how each sandbox stands, and again only once that changed", async () => {
    const { announceDesktopPresence } = await load();
    const links = page({ __INTENTIC_DESKTOP__: { ...DESKTOP_APP, presence: true } });
    announceDesktopPresence(ROWS);
    announceDesktopPresence(ROWS.map((row) => ({ ...row })));
    announceDesktopPresence(ROWS.slice(1));
    // What a sandbox has not said is left out, as the app's presence.rs reads an absent count.
    expect(links().map(list)).toEqual([[ROWS[0], { id: `b`, presence: `asleep` }], [{ id: `b`, presence: `asleep` }]]);
});

test("the app is told what each pinned sandbox has, and again only once that changed", async () => {
    const { announceDesktopApps } = await load();
    const links = page({ __INTENTIC_DESKTOP__: { ...DESKTOP_APP, pinnedApps: true } });
    announceDesktopApps(`a`, [GIMP]);
    announceDesktopApps(`b`, []);
    announceDesktopApps(`a`, [{ ...GIMP }]);
    announceDesktopApps(`a`, [{ ...GIMP, running: false }]);
    expect(links().map((link) => [new URL(link).searchParams.get(`sandbox`), list(link)])).toEqual([
        [`a`, [GIMP]],
        [`b`, []],
        [`a`, [{ ...GIMP, running: false }]],
    ]);
});

test("the app is told the folders of the sandbox its PC came with, and again only once those changed", async () => {
    const { announceDesktopFolders } = await load();
    const links = page({ __INTENTIC_DESKTOP__: { ...DESKTOP_APP, ownFolders: true } });
    const notes = { path: `notes & plans`, pinned: true } as const;
    announceDesktopFolders(`own1`, [notes, { path: `shop` }]);
    announceDesktopFolders(`own1`, [{ ...notes }, { path: `shop` }]);
    announceDesktopFolders(`own1`, []);
    expect(links().map((link) => [new URL(link).host, new URL(link).searchParams.get(`sandbox`), list(link)])).toEqual([
        [`folders`, `own1`, [notes, { path: `shop` }]],
        [`folders`, `own1`, []],
    ]);
});

test("nothing is told where nobody would take it", async () => {
    const { announceDesktopApps, announceDesktopFolders, announceDesktopPresence } = await load();
    // A browser, an app from before it took either, and the app's face on this computer's own sandboxes.
    const taking = { ...DESKTOP_APP, pinnedApps: true, presence: true, ownFolders: true };
    for (const window of [{}, { __INTENTIC_DESKTOP__: DESKTOP_APP }, { __INTENTIC_DESKTOP__: taking, __INTENTIC_SANDBOX_FACE__: true }]) {
        const links = page(window);
        announceDesktopPresence(ROWS);
        announceDesktopApps(`a`, [GIMP]);
        announceDesktopFolders(`a`, [{ path: `shop` }]);
        expect(links()).toEqual([]);
    }
});
