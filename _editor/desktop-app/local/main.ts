import { faceOf, holdEarlyNavigation, LOCAL_REPOINT_EVENT, type LocalFace } from "@intentic/web/local";
import { windowRelay } from "../src/account";
import { localRoster } from "../src/desktop";
import { installHost } from "../src/host";
import { registerDesktopCatalog } from "../src/i18n";
import { seedFolderSession, seedFolderWindow } from "./folderSession";
import { installPlatform, storedListKeeping } from "./platform";
import { editorChunk, FACE_EVENT, faceArrives, warmModule } from "./warm";

// The local face's entry: what must be true before the editor's own entry runs, the way the demo prepares it
// (_site/demo/src/main.ts), with the app's intentic-files sidecar standing where the demo's fixture daemon stands. The
// window's credentials are written where the editor already reads them, never faked past it.

// A dev server has no app to inject the window's facts, so it takes them from the address instead
// (`/files/local?daemon=…&token=…&id=…&name=…&path=…[&file=…][&home=1][&sandbox=1][&tab=1][&unpacked=1]`), and keeps them for the tab's reloads, since
// the address is rewritten below; a build only ever reads the app's.
const DEV_FACE_KEY = `intentic.local.devFace`;
const devFace = (): LocalFace | undefined => {
    if (!import.meta.env.DEV) {
        return undefined;
    }
    const query = new URL(window.location.href).searchParams;
    const [daemonUrl, token, id, name, path] = [`daemon`, `token`, `id`, `name`, `path`].map((key) => query.get(key) ?? undefined);
    if (daemonUrl === undefined || token === undefined || id === undefined || name === undefined || path === undefined) {
        const kept = sessionStorage.getItem(DEV_FACE_KEY);
        // SAFETY: the tab's own storage, written below from a face this function built; a dev server's tab only.
        return kept === null ? undefined : (JSON.parse(kept) as LocalFace);
    }
    const face: LocalFace = {
        daemonUrl,
        token,
        id,
        name,
        path,
        file: query.get(`file`) ?? undefined,
        home: query.get(`home`) === `1`,
        // A folder that already has its own sandbox, for the way to it and its bring-back.
        sandbox: query.get(`sandbox`) === `1`,
        tab: query.get(`tab`) === `1`,
        unpacked: query.get(`unpacked`) === `1`,
    };
    sessionStorage.setItem(DEV_FACE_KEY, JSON.stringify(face));
    return face;
};

// The editor's entry, imported only once the window has a face. A function the boot calls rather than an import
// statement, so that a window still waiting for its face can name the editor's chunk without running it (warm.ts).
const loadEditor = async (): Promise<void> => {
    await import(`@intentic/web/main`);
};

// A dev server in a browser has no app behind it: the app's commands are answered by a stand-in (devDesktop.ts), so the
// shell and This device can be looked at. Never in a build, and never inside the app itself.
const standInForTheApp = async (): Promise<void> => {
    if (import.meta.env.DEV && !(`__TAURI_INTERNALS__` in window)) {
        const { installDevDesktop } = await import(`./devDesktop`);
        installDevDesktop();
    }
};

// Another folder pointed at in this window's place (the app's local.rs `point`): its session is seeded before the
// editor hears of it, since the editor moves to it in place (the web's local/folderSwitch.ts, listening after this) and
// asks with that session at once. On a page still booting nothing takes the event, the app reloads it, and the boot
// below seeds the same.
const seedPointedSession = (event: Event): void => {
    const face = event instanceof CustomEvent ? faceOf(event.detail) : undefined;
    if (face !== undefined) {
        seedFolderSession(face);
    }
};

// What a window has of the app: its commands, the account, and its half of the shell.
const joinTheApp = async (face: LocalFace): Promise<void> => {
    window.addEventListener(LOCAL_REPOINT_EVENT, seedPointedSession);
    await standInForTheApp();
    // The account's calls ride the app (platform.ts `RELAYED`), when there is an app: a page in a test's browser has none.
    // The last sandbox list the platform gave is kept in this origin's storage, under the account the app names.
    if (`__TAURI_INTERNALS__` in window) {
        installPlatform(face, windowRelay, storedListKeeping(async () => (await localRoster()).account?.email ?? null));
    } else {
        installPlatform(face);
    }
    // The app's own words (This device, the tile it adds), registered before the editor starts its languages, and its
    // half of the shell, on the window before the router reads it (src/host.ts).
    await registerDesktopCatalog();
    installHost(face);
};

const boot = async (face: LocalFace): Promise<void> => {
    window.__INTENTIC_LOCAL__ = face;
    seedFolderWindow(face);
    if (face.tab === true) {
        // A tab of Intentic Browser's asks the app nothing, and would be refused: neither its commands nor the account.
        installPlatform(face);
    } else {
        await joinTheApp(face);
    }
    // The local page's one address, whatever the window was opened at: the app answers `files/local` with this page and
    // nothing below it. The screen the window was on rides the hash (the editor's router keeps its route there).
    window.history.replaceState(window.history.state, ``, `${import.meta.env.BASE_URL}local${window.location.hash}`);
    await loadEditor();
};

// While a window waits for its face, the webview can already fetch and compile the editor's chunk, so the face lands
// on a page with only the running left to do. A build only: the dev server names its modules by path, and serves them
// fast enough. Anything that goes wrong here is the warm-up's loss alone, never the window's.
const warmEditor = (): void => {
    if (import.meta.env.DEV) {
        console.warn(`This window has no folder yet. It waits for the app's ${FACE_EVENT}, or opens with ?daemon=…&token=…&id=…&name=…&path=…`);
        return;
    }
    try {
        const chunk = editorChunk(loadEditor.toString(), import.meta.url);
        if (chunk !== undefined) {
            warmModule(chunk, document);
        }
    } catch (error) {
        console.warn(`[local] the editor could not be warmed; it loads when the folder arrives:`, error);
    }
};

// Where the app sends this window while it still boots is kept until the shell listens (the web's local.ts).
holdEarlyNavigation();
const given = window.__INTENTIC_LOCAL__ ?? devFace();
if (given === undefined) {
    warmEditor();
}
await boot(given ?? (await faceArrives(window)));
