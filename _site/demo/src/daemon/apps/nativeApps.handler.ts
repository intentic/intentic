import { refuse } from "@intentic/contract-serve";
import {
    ARCHIVE_PAGE_SIZE,
    type AppCategory,
    type AppJob,
    type AppMark,
    type AppsState,
    type ArchiveHit,
    deviceOfPlace,
    type InstalledApp,
    SANDBOX_PLACE,
} from "@intentic/sandbox-contract/schemas/native-apps";
import { FEATURED_AGENT_ID } from "../../fixture/fleet";
import { demoQuiet } from "../../mode";
import { demoState } from "../../states";
import { LAPTOP_SANDBOX } from "../../world/sandboxRegistry";
import type { Doors } from "../doors";
import { pushRuntime } from "../runtimePush";
import { DEMO_FITS, DEMO_LISTINGS, DEMO_PLACES, demoSources, WINDOWS_APPS } from "./appsCatalog";
import { describeInstaller, windowsSupport } from "./installers";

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
    // Without Windows support nothing here offers a Windows build at all.
    fits: DEMO_FITS.filter(({ source }) => source !== WINDOWS_APPS || !windowsSupport.lacking()),
    installed: [...installed],
    jobs: [...jobs],
    sources: demoSources(!demoQuiet()).filter(({ source }) => source !== WINDOWS_APPS || !windowsSupport.lacking()),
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

// An install from a file: a Windows installer has a window of its own, which the reader goes through (for the demo, six seconds of
// it), after what it lacks here is added; a package installs by itself. Its end stays, for the sheet to say it.
const SUPPORT = [`Adding Windows support`, `Downloading Windows support`, `Starting Windows support`];
const stepFile = (moving: AppJob, spent: number, next: (patch: Partial<AppJob>) => AppJob): AppJob => {
    if (moving.phase === `queued`) {
        if (moving.place === SANDBOX_PLACE && moving.source === WINDOWS_APPS) {
            return windowsSupport.lacking() ? next({ phase: `setup`, detail: SUPPORT[0] }) : next({ phase: `setup`, detail: `Preparing Wine for it` });
        }
        return moving.source === `device` ? next({ phase: `download`, detail: `Sending it to ${deviceOfPlace(moving.place) ?? ``}`, progress: { done: 0, total: 38 * MB } }) : next({ phase: `install` });
    }
    if (moving.phase === `setup`) {
        const at = SUPPORT.indexOf(moving.detail ?? ``);
        if (spent < (at === 1 ? 8 : 2)) {
            return moving;
        }
        if (at !== -1 && at < SUPPORT.length - 1) {
            return next({ detail: SUPPORT[at + 1] });
        }
        windowsSupport.added();
        return next({ phase: `waiting`, detail: `${moving.name}'s installer is waiting for you`, window: `0x2a00007` });
    }
    if (moving.phase === `download`) {
        const total = moving.progress?.total ?? MB;
        const done = Math.min(total, (moving.progress?.done ?? 0) + total / 6);
        return done < total ? { ...moving, progress: { done, total } } : next({ phase: `waiting`, progress: undefined, detail: undefined, window: `Its installer is open on this computer's screen` });
    }
    if (moving.phase === `waiting` ? spent < 9 : spent < 4) {
        return moving;
    }
    const key = keyOf(moving);
    land(moving);
    return next({ phase: `done`, key, detail: undefined, window: undefined });
};

// One tick of a job: undefined once it has ended.
const step = (moving: AppJob): AppJob | undefined => {
    const spent = (ticks.get(moving.id) ?? 0) + 1;
    ticks.set(moving.id, spent);
    const next = (patch: Partial<AppJob>): AppJob => {
        ticks.set(moving.id, 0);
        return { ...moving, ...patch, updatedAt: iso(Date.now()) };
    };
    if (moving.file !== undefined) {
        return stepFile(moving, spent, next);
    }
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
        if ((moving.phase === `waiting` && moving.file === undefined) || moving.phase === `failed` || moving.phase === `done`) {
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

/* ---- Debian's other apps ------------------------------------------------------------------------------------------ */

// Not in the catalog above. A search in the sandbox lists these behind the shelves: a Debian package, its version, and
// that nobody tried it here. A letter on a colour, never a slug.
const debianApp = (id: string, name: string, summary: string, category: AppCategory, color: string, version: string): ArchiveHit => ({
    listing: {
        id,
        name,
        summary,
        category,
        mark: { color },
        builds: [`linux`],
        packages: { debian: id },
    },
    fit: {
        listing: id,
        place: SANDBOX_PLACE,
        source: `debian`,
        build: `linux`,
        how: `Debian package`,
        verdict: `untested`,
        facts: [],
        shots: [],
        recommended: true,
        archive: { version },
    },
});

const ARCHIVE: readonly ArchiveHit[] = [
    debianApp(`geany`, `Geany`, `A small editor`, `tools`, `#4C6B22`, `2.0-1`),
    debianApp(`darktable`, `Darktable`, `Photo editor`, `design`, `#1B1B1B`, `5.0.1-1`),
    debianApp(`filezilla`, `FileZilla`, `File transfer`, `tools`, `#BF1E2E`, `3.67.0-1`),
    debianApp(`hexchat`, `HexChat`, `IRC chat`, `chat`, `#2E3B4E`, `2.16.2-1`),
];

const archiveOf = (id: string | undefined): ArchiveHit | undefined => ARCHIVE.find((hit) => hit.listing.id === id);

/* ---- The doors ---------------------------------------------------------------------------------------------------- */

export const nativeAppsDoors = {
    state: (_ask, { url }) => (url.origin === LAPTOP_SANDBOX.origin ? laptopState() : state()),
    install: ({ listing, place, source }) => {
        const fromArchive = place === SANDBOX_PLACE && source === `debian` ? archiveOf(listing) : undefined;
        const fit = DEMO_FITS.find((candidate) => candidate.listing === listing && candidate.place === place && candidate.source === source) ?? fromArchive?.fit;
        if (fit === undefined || fit.verdict === `blocked`) {
            return refuse(`${listingOf(listing)?.name ?? fromArchive?.listing.name ?? listing} can't be installed there.`, 409);
        }
        const known = listingOf(listing);
        return begin(
            fresh({
                op: `install`,
                place,
                source,
                listing,
                name: known?.name ?? fromArchive?.listing.name ?? listing,
                mark: known?.mark ?? fromArchive?.listing.mark ?? markOf(listing),
                progress: { done: 0, total: fit.downloadBytes ?? 50 * MB },
            }),
        );
    },
    file: ({ path }) => describeInstaller(path),
    // One in the workspace, or on the PC; whichever source takes its kind installs it.
    installFile: ({ place, path }) => {
        const { file, name, mark, listing } = describeInstaller(path);
        const kind = file.slice(file.lastIndexOf(`.`)).toLowerCase();
        const source = place === SANDBOX_PLACE ? (kind === `.deb` || kind === `.appimage` ? `debian` : WINDOWS_APPS) : `device`;
        const taken = (source === `device` ? DEMO_PLACES.find((one) => one.place === place)?.files : demoSources(false).find((entry) => entry.source === source)?.files) ?? [];
        if (!taken.includes(kind)) {
            return refuse(`Nothing here installs a ${kind} file. Try ${taken.join(`, `)}.`, 400);
        }
        return begin(fresh({ op: `install`, place, source, listing, name, mark, file: path }));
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
    // Debian's other apps, behind the curated shelves. This list is local. ?debian= holds the read open, or answers
    // offline, signature or unread.
    archive: ({ q, id, offset = 0 }) => {
        const asked = demoState(`debian`);
        if (asked === `reading`) {
            return new Promise<never>(() => undefined);
        }
        if (asked === `offline` || asked === `signature` || asked === `unread`) {
            return { hits: [], problem: asked };
        }
        if (id !== undefined) {
            const found = archiveOf(id);
            return { hits: found === undefined ? [] : [found] };
        }
        const words = (q ?? ``)
            .trim()
            .toLocaleLowerCase()
            .split(/\s+/u)
            .filter((word) => word !== ``);
        if (words.length === 0) {
            return { hits: [] };
        }
        const matches = ARCHIVE.filter((hit) => {
            const text = `${hit.listing.id} ${hit.listing.name} ${hit.listing.summary}`.toLocaleLowerCase();
            return words.every((word) => text.includes(word));
        });
        return { hits: matches.slice(offset, offset + ARCHIVE_PAGE_SIZE), total: matches.length };
    },
} satisfies Doors<`nativeApps`>;
