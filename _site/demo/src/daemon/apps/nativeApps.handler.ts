import { refuse } from "@intentic/contract-serve";
import {
    type AppJob,
    type AppMark,
    type AppsState,
    deviceOfPlace,
    type InstalledApp,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";
import { FEATURED_AGENT_ID } from "../../fixture/fleet";
import { demoQuiet } from "../../mode";
import { LAPTOP_SANDBOX } from "../../world/sandboxRegistry";
import type { Doors } from "../doors";
import { pushRuntime } from "../runtimePush";
import { DEMO_FITS, DEMO_LISTINGS, DEMO_PLACES, demoSources, WINDOWS_APPS } from "./appsCatalog";

// THE APPS VIEW'S PROGRAMS WITH A WINDOW (GET /apps and its presses), for the demo. The sandbox has Firefox and GIMP
// (running; GIMP, on this computer's screen, has a picture nobody saved) and LibreOffice; ada-pc has Discord (running), Figma, Notepad++ and 7-Zip. Install really moves: a job downloads
// in steps, sets up (a Wine prefix for a Windows build), installs, and lands in its place's dock, each step pushed on the
// `apps` domain as the daemon pushes it. Everything mode adds an install that failed (ShareX in Wine) and a Steam game
// whose install waits for a press in Steam's window.

const AT = Date.UTC(2026, 11, 21, 9, 0);
const iso = (at: number): string => new Date(at).toISOString();
// Binary megabytes, as the view counts bytes back (formatBytes).
const MB = 1_048_576;

const listingOf = (id: string) => DEMO_LISTINGS.find((listing) => listing.id === id);
const markOf = (id: string): AppMark => listingOf(id)?.mark ?? { color: `#64748B` };

const app = (key: string, place: string, listing: string, build: `linux` | `windows`, more: Partial<InstalledApp>): InstalledApp => ({
    key,
    place,
    source: key.slice(0, key.indexOf(`:`)),
    listing,
    build,
    name: listingOf(listing)?.name ?? listing,
    mark: markOf(listing),
    running: false,
    opens: place === SANDBOX_PLACE ? `browsers` : `device`,
    removable: true,
    stoppable: place === SANDBOX_PLACE,
    ...more,
});

const installed: InstalledApp[] = [
    // In the base image: it runs, and only a rebuild without it takes it out.
    app(`debian:firefox-esr`, SANDBOX_PLACE, `firefox`, `linux`, { running: true, version: `128.6.0esr`, sizeBytes: 260 * MB, removable: false }),
    app(`debian:gimp`, SANDBOX_PLACE, `gimp`, `linux`, { running: true, opens: `screen`, version: `3.0.4`, sizeBytes: 410 * MB }),
    app(`debian:libreoffice`, SANDBOX_PLACE, `libreoffice`, `linux`, { version: `25.2.3`, sizeBytes: 690 * MB }),
    app(`device:ada-pc:Discord.Discord`, `device:ada-pc`, `discord`, `windows`, { running: true, version: `1.0.9175` }),
    app(`device:ada-pc:Figma.Figma`, `device:ada-pc`, `figma`, `windows`, { version: `125.1.5` }),
    app(`device:ada-pc:Notepad++.Notepad++`, `device:ada-pc`, `notepad-plus-plus`, `windows`, { version: `8.7.1` }),
    app(`device:ada-pc:7zip.7zip`, `device:ada-pc`, `7zip`, `windows`, { version: `24.09` }),
];

const job = (id: string, listing: string, more: Partial<AppJob> & Pick<AppJob, `phase` | `place` | `source`>): AppJob => ({
    id,
    op: `install`,
    listing,
    name: listingOf(listing)?.name ?? listing,
    mark: markOf(listing),
    fixable: false,
    startedAt: iso(AT - 6 * 60_000),
    updatedAt: iso(AT - 5 * 60_000),
    ...more,
});

const jobs: AppJob[] = demoQuiet()
    ? []
    : [
          job(`job-sharex`, `sharex`, {
              place: SANDBOX_PLACE,
              source: WINDOWS_APPS,
              phase: `failed`,
              error: `The installer stopped with exit code 2: .NET Framework 4.8 did not install in ShareX's Wine prefix.`,
          }),
          job(`job-portal-2`, `portal-2`, {
              place: SANDBOX_PLACE,
              source: WINDOWS_APPS,
              phase: `waiting`,
              detail: `Choose Install in Steam's window`,
          }),
      ];

const state = (): AppsState => ({
    places: [...DEMO_PLACES],
    listings: [...DEMO_LISTINGS],
    fits: [...DEMO_FITS],
    installed: [...installed],
    jobs: [...jobs],
    sources: demoSources(!demoQuiet()),
});

// What Ada's laptop has: some of the same, and some this sandbox lacks, which Get apps offers to copy with their sign-ins.
const laptopState = (): AppsState => ({
    ...state(),
    jobs: [],
    installed: [
        app(`debian:gimp`, SANDBOX_PLACE, `gimp`, `linux`, { version: `3.0.4` }),
        app(`debian:discord`, SANDBOX_PLACE, `discord`, `linux`, { running: true, version: `0.0.84` }),
        app(`debian:obsidian`, SANDBOX_PLACE, `obsidian`, `linux`, { version: `1.8.4` }),
        app(`debian:telegram`, SANDBOX_PLACE, `telegram`, `linux`, { version: `5.10.3` }),
        app(`debian:thunderbird`, SANDBOX_PLACE, `thunderbird`, `linux`, { version: `128.6.0` }),
    ],
});

/* ---- Jobs moving ------------------------------------------------------------------------------------------------ */

const TICK = 700;
// How many ticks each job has spent in its phase.
const ticks = new Map<string, number>();
let timer: ReturnType<typeof setInterval> | undefined;
let made = 0;

// The key the app lands under once installed, as each source names its own.
const keyOf = (moving: AppJob): string => {
    const id = moving.listing ?? moving.name.toLowerCase().replaceAll(/[^a-z0-9.+-]+/gu, `-`);
    const device = deviceOfPlace(moving.place);
    if (device !== undefined) {
        return `device:${device}:${id}`;
    }
    return moving.source === WINDOWS_APPS ? `${WINDOWS_APPS}:app:${id}` : `debian:${id}`;
};

// The job's end: the app lands in its place's dock, or leaves it.
const land = (moving: AppJob): undefined => {
    const key = moving.key ?? keyOf(moving);
    if (moving.op === `remove`) {
        installed.splice(
            installed.findIndex((entry) => entry.key === key),
            1,
        );
        return undefined;
    }
    const build = DEMO_FITS.find((fit) => fit.listing === moving.listing && fit.place === moving.place && fit.source === moving.source)?.build;
    installed.push({
        key,
        place: moving.place,
        source: moving.source,
        listing: moving.listing,
        build: build ?? (moving.source === `debian` ? `linux` : `windows`),
        name: moving.name,
        mark: moving.mark,
        running: false,
        opens: moving.place === SANDBOX_PLACE ? `browsers` : `device`,
        removable: true,
        stoppable: moving.place === SANDBOX_PLACE,
    });
    return undefined;
};

// A ninth of the bytes a tick; then a Windows build sets up its Wine prefix, and anything else installs.
const download = (moving: AppJob, next: (patch: Partial<AppJob>) => AppJob): AppJob => {
    const total = moving.progress?.total ?? 50 * MB;
    const done = Math.min(total, (moving.progress?.done ?? 0) + total / 9);
    if (done < total) {
        return { ...moving, progress: { done, total }, updatedAt: iso(Date.now()) };
    }
    return moving.source === WINDOWS_APPS
        ? next({ phase: `setup`, progress: undefined, detail: `Setting up Wine for ${moving.name}` })
        : next({ phase: `install`, progress: undefined, detail: undefined });
};

// One tick of a job: undefined once it has ended.
const step = (moving: AppJob): AppJob | undefined => {
    const spent = (ticks.get(moving.id) ?? 0) + 1;
    ticks.set(moving.id, spent);
    const next = (patch: Partial<AppJob>): AppJob => {
        ticks.set(moving.id, 0);
        return { ...moving, ...patch, updatedAt: iso(Date.now()) };
    };
    if (moving.phase === `queued`) {
        return next({ phase: `download`, progress: { done: 0, total: moving.progress?.total ?? 50 * MB } });
    }
    if (moving.phase === `download`) {
        return download(moving, next);
    }
    if (moving.phase === `setup`) {
        return spent < 3 ? moving : next({ phase: `install`, detail: moving.source === WINDOWS_APPS ? `Running ${moving.name}'s installer` : undefined });
    }
    if (moving.phase === `install`) {
        return spent < 4 ? moving : land(moving);
    }
    return moving;
};

const advance = (): void => {
    let moved = false;
    for (const [index, moving] of [...jobs.entries()].toReversed()) {
        if (moving.phase === `waiting` || moving.phase === `failed`) {
            continue;
        }
        moved = true;
        const next = step(moving);
        if (next === undefined) {
            jobs.splice(index, 1);
            ticks.delete(moving.id);
        } else {
            jobs[index] = next;
        }
    }
    pushRuntime(`apps`);
    if (!moved && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
    }
};

const begin = (started: AppJob): AppJob => {
    jobs.push(started);
    ticks.set(started.id, 0);
    timer ??= setInterval(advance, TICK);
    pushRuntime(`apps`);
    return started;
};

const fresh = (patch: Pick<AppJob, `op` | `place` | `source` | `name` | `mark`> & Partial<AppJob>): AppJob => {
    made += 1;
    return { id: `job-demo-${made}`, phase: `queued`, fixable: false, startedAt: iso(Date.now()), updatedAt: iso(Date.now()), ...patch };
};

const installedApp = (key: string): InstalledApp => installed.find((entry) => entry.key === key) ?? refuse(`No app ${key} is installed.`, 404);

/* ---- The doors ---------------------------------------------------------------------------------------------------- */

export const nativeAppsDoors = {
    state: (_ask, { url }) => (url.origin === LAPTOP_SANDBOX.origin ? laptopState() : state()),
    install: ({ listing, place, source }) => {
        const fit = DEMO_FITS.find((candidate) => candidate.listing === listing && candidate.place === place && candidate.source === source);
        if (fit === undefined || fit.verdict === `blocked`) {
            return refuse(`${listingOf(listing)?.name ?? listing} can't be installed there.`, 409);
        }
        return begin(
            fresh({
                op: `install`,
                place,
                source,
                listing,
                name: listingOf(listing)?.name ?? listing,
                mark: markOf(listing),
                progress: { done: 0, total: fit.downloadBytes ?? 50 * MB },
            }),
        );
    },
    // The file was uploaded into the workspace first; whichever source takes its kind installs it.
    installFile: ({ place, path }) => {
        const file = path.split(`/`).at(-1) ?? path;
        const kind = file.slice(file.lastIndexOf(`.`)).toLowerCase();
        const source = place === SANDBOX_PLACE ? (kind === `.deb` ? `debian` : WINDOWS_APPS) : `device`;
        const taken = demoSources(false).find((entry) => entry.source === source)?.files ?? [];
        if (!taken.includes(kind)) {
            return refuse(`Nothing here installs a ${kind} file. Try ${taken.join(`, `)}.`, 400);
        }
        return begin(fresh({ op: `install`, place, source, name: file.slice(0, file.lastIndexOf(`.`)), mark: { color: `#64748B` }, progress: { done: 0, total: 30 * MB } }));
    },
    open: ({ key, where }) => {
        const opened = installedApp(key);
        opened.running = true;
        opened.problem = undefined;
        pushRuntime(`apps`);
        // The sandbox desktop's own windows are the demo's (desktop.ts): its app opens on the desktop as a whole.
        return { opens: where === `desktop` && opened.opens === `screen` ? `browsers` : opened.opens };
    },
    // GIMP asks about its unsaved picture the first time, so the press that ends it outright is there to see.
    stop: (input) => {
        const stopped = `key` in input ? installedApp(input.key) : undefined;
        if (stopped?.listing === `gimp` && input.force !== true) {
            return { running: true };
        }
        if (stopped !== undefined) {
            stopped.running = false;
            pushRuntime(`apps`);
        }
        return { running: false };
    },
    remove: ({ key }) => {
        const removed = installedApp(key);
        if (!removed.removable) {
            return refuse(`${removed.name} came with the sandbox's image and stays.`, 409);
        }
        return begin(fresh({ op: `remove`, place: removed.place, source: removed.source, listing: removed.listing, key, name: removed.name, mark: removed.mark, phase: `install` }));
    },
    cancel: ({ id, source }) => {
        const index = jobs.findIndex((entry) => entry.id === id && entry.source === source);
        if (index !== -1) {
            jobs.splice(index, 1);
            ticks.delete(id);
            pushRuntime(`apps`);
        }
        return { ok: true as const };
    },
    // As the extension answers a lift with no handler of its own: nothing waits on a card the demo could show.
    lift: () => ({}),
    // The demo keeps no install log; the agent at work on the board stands in for the one a real fix would start.
    fix: () => ({ conversation: FEATURED_AGENT_ID }),
} satisfies Doors<`nativeApps`>;
