import type { SandboxSummary } from "@intentic/api-contract";
import { isProjectDirName } from "@intentic/sandbox-contract/ids/project-dir";
import { type RouteLocationNormalized, type RouteLocationRaw, stringifyQuery } from "vue-router";

// `?sandbox=<id>` on a link into the workspace (`/?sandbox=<id>`): the desktop app opening the workspace on the sandbox
// it keeps a folder in sync with, or the one picked in a local window's switcher, whichever one this browser had open
// last. The id is the platform's, and it is taken only when it names a sandbox this account already lists: a link is
// not a grant, so any other is dropped. The reader who asked for it is told (`missing`): the local window lists the
// sandboxes the workspace last saw, so one removed since is a row that lands here, on the sandbox open before. Only
// the shell reads it, after the setup gate: /setup gives the same key its own meaning (the unfinished row to resume),
// and the gate has already listed the account's sandboxes by then.
//
// `&project=<folder>` beside it is the desktop app opening a project's sandbox from the folder's own window: the
// workspace opens scoped to that folder (app/projectScope.ts), whatever scope it was last left on. The daemon's hello
// names the folder too, but only the first time this browser hears it, and only from a daemon that knows to say it;
// the owner's first project opened on the `/work` around the folder, which read as "a sandbox in the parent of the
// folder I was viewing" (2026-10-05). A folder name a project cannot have is ignored, as is a project with no sandbox.
//
// `&rail=unrolled` beside it is the rail the local window had at the press (switcherPlace.ts `openFromFolder`): a sandbox
// picked on This computer's rail unrolled onto every sandbox lands with the workspace's rail unrolled too, that sandbox lit
// among the others (`landing`), as a press on its tile in the workspace does. Until 2026-12-14 it landed inside the
// sandbox, and the rail the reader had pressed on folded every other sandbox away into the cluster.

export interface SandboxArrivalHost {
    /**
     * The list this page already holds, looked in first: the desktop app's press on a sandbox (This computer's rail, the
     * bar, the tray) swaps this page in before it is told where to go, so a list past its cache asked of the platform
     * then kept the sandbox the reader left on screen for a round trip under the press on another (2026-12-21).
     */
    readonly held?: () => readonly SandboxSummary[];
    readonly list: () => Promise<readonly SandboxSummary[]>;
    /**
     * The list asked of the platform again, past any cache: a sandbox the desktop app has just made for a folder is the
     * account's before this page has heard of it, and is looked for once more before it is called gone.
     */
    readonly refresh?: () => Promise<readonly SandboxSummary[]>;
    readonly select: (id: string) => void;
    /** The named sandbox is not one this account lists, so the shell opens on the one it had open. */
    readonly missing?: () => void;
    /** Opens the named sandbox on one of its project folders (`&project=`), the folder's window having asked for it. */
    readonly scope?: (id: string, project: string) => void;
    /**
     * Where a link naming a sandbox and nothing more (`/?sandbox=<id>`) lands once that sandbox is selected: inside it,
     * since the bare address alone opens Home (lib/routes/firstScreens.ts); in Home's frame when the link asks for the rail
     * unrolled (`rail`). Absent, the bare address is replayed as it is.
     */
    readonly landing?: (id: string, rail: ArrivalRail) => string;
    /**
     * Where a link naming a sandbox and a page of it the way addresses did before frames (`/workspace?sandbox=<id>`)
     * lands: that page, at the address naming that sandbox. None for an address that is no such page. Absent, the page's
     * address is replayed without the sandbox, which leaves it to mean the one on screen.
     */
    readonly page?: (id: string, address: string) => string | undefined;
}

/** The rail a link asks the workspace to arrive with: `unrolled` onto every sandbox, or none named. */
export type ArrivalRail = `unrolled` | undefined;

/** What the rule reads of a route: a guard's route and one the router resolved for the desktop app alike (index.ts). */
export type SandboxArrivalRoute = Pick<RouteLocationNormalized, `path` | `query` | `hash` | `redirectedFrom`>;

// Selects the named sandbox before the shell mounts, so nothing connects to the one active before, then replays the
// link without the id. The replay passes the home redirect again, which already chose a landing by the old sandbox's
// role (a guest's home is its chat), and every other query key rides along. A link to the bare address with a sandbox
// named asks for that sandbox, so it lands inside it (`landing`) rather than on Home, which the bare address opens; one
// to a page lands on that page of it (`page`).
export const arriveOnSandbox = async (to: SandboxArrivalRoute, sandbox: SandboxArrivalHost): Promise<true | RouteLocationRaw> => {
    const named = to.query[`sandbox`];
    if (named === undefined) {
        return true;
    }
    const matching = (rows: readonly SandboxSummary[]): SandboxSummary | undefined => rows.find((entry) => entry.id === named);
    const found =
        matching(sandbox.held?.() ?? []) ??
        matching(await sandbox.list()) ??
        (typeof named === `string` && sandbox.refresh !== undefined ? matching(await sandbox.refresh()) : undefined);
    if (found !== undefined) {
        sandbox.select(found.id);
        const project = to.query[`project`];
        if (typeof project === `string` && isProjectDirName(project)) {
            sandbox.scope?.(found.id, project);
        }
    } else if (named !== null && !Array.isArray(named)) {
        // A key given twice, or bare, names no one sandbox, so there is none to say is gone.
        sandbox.missing?.();
    }
    const asked = to.redirectedFrom ?? to;
    const { sandbox: _dropped, project: _scoped, rail: word, ...query } = asked.query;
    const rail: ArrivalRail = word === `unrolled` ? `unrolled` : undefined;
    // Named from here on by its address alone: replayed with the sandbox only dropped, the page was the one of the sandbox
    // on screen, so the Android app's Workspace tab kept showing the sandbox the reader had left (2026-12-26).
    const search = stringifyQuery(query);
    const shown = found === undefined ? undefined : sandbox.page?.(found.id, `${asked.path}${search === `` ? `` : `?${search}`}${asked.hash}`);
    if (shown !== undefined) {
        return shown;
    }
    const landing = asked.path === `/` && found !== undefined && sandbox.landing !== undefined ? sandbox.landing(found.id, rail) : asked.path;
    return { path: landing, query, hash: asked.hash };
};
