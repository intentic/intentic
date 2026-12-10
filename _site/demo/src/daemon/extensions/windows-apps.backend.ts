import type { RawContext } from "@intentic/contract-serve";
import { json } from "../../transport";

// The windows-apps extension's backend namespace (/x/intentic.windows-apps), which its Apps rail view reads through
// `api.backend`: GET /state polled, GET /catalog once, and the presses. The fixture holds the states the view is built
// to show — a running app, an interactive installer waiting, a failed install, a silent download in flight, Steam with
// games, a stopped VM — and mutates on the presses, so Install really does put a job on the board and Cancel really does
// end one. Download jobs advance a step per /state read, the way the real one's status file would.

const APPS = `/x/intentic.windows-apps`;

const iso = (minutesAgo: number): string => new Date(Date.now() - minutesAgo * 60_000).toISOString();

const verdict = (level: `works` | `issues` | `blocked` | `untested`, reason: string, host: `cpu` | `gpu` | `screen`, fix?: unknown) =>
    ({ level, reason, host, ...(fix === undefined ? {} : { fix }) }) as never;

const untested = verdict(`untested`, `untested`, `cpu`);

const catalogEntry = (entry: Record<string, unknown>) => ({
    tier: `wine`,
    requires: {},
    verdicts: { cpu: `untested`, gpu: `untested`, screen: `untested` },
    tested: [],
    ...entry,
});

const catalog = {
    generatedAt: iso(60 * 24),
    sources: [
        { id: `intentic`, name: `Intentic`, url: `https://intentic.dev`, licence: `MIT` },
        { id: `winget`, name: `winget-pkgs`, url: `https://github.com/microsoft/winget-pkgs`, licence: `MIT` },
        { id: `protondb`, name: `ProtonDB`, url: `https://www.protondb.com`, licence: `CC BY-SA 4.0`, attribution: `Compatibility ratings: ProtonDB` },
    ],
    entries: [
        catalogEntry({
            id: `notepad-plus-plus`, name: `Notepad++`, kind: `app`, category: `Utilities`,
            summary: `A fast text and code editor for Windows.`, color: `#90A959`,
            install: { url: `https://example.com/npp.exe`, sha256: `0`.repeat(64), version: `8.7.1`, type: `exe`, silentArgs: [`/S`], sizeMB: 24 },
            local: verdict(`works`, `works`, `cpu`), installedAs: `notepad-plus-plus`,
        }),
        catalogEntry({
            id: `7zip`, name: `7-Zip`, kind: `app`, category: `Utilities`,
            summary: `Compress and extract archives.`, color: `#E84141`,
            install: { url: `https://example.com/7z.exe`, sha256: `0`.repeat(64), version: `24.09`, type: `exe`, silentArgs: [`/S`], sizeMB: 1.6 },
            local: verdict(`works`, `works`, `cpu`), installedAs: `7zip`,
        }),
        catalogEntry({
            id: `gimp`, name: `GIMP`, kind: `app`, category: `Utilities`,
            summary: `Image editor: retouch, compose, author.`, color: `#5C5543`,
            install: { url: `https://example.com/gimp.exe`, sha256: `0`.repeat(64), version: `3.0.2`, type: `exe`, sizeMB: 280 },
            local: verdict(`issues`, `issues`, `cpu`), note: `Its windows draw on the CPU desktop only.`,
            installedAs: `gimp`,
        }),
        catalogEntry({
            id: `inkscape`, name: `Inkscape`, kind: `app`, category: `Utilities`,
            summary: `Vector graphics editor.`, color: `#E74646`,
            install: { url: `https://example.com/inkscape.exe`, sha256: `0`.repeat(64), version: `1.4.2`, type: `exe`, sizeMB: 190 },
            local: verdict(`issues`, `issues`, `cpu`), note: `The installer asks to be clicked through once.`,
        }),
        catalogEntry({
            id: `vlc`, name: `VLC media player`, kind: `app`, category: `Media`,
            summary: `Plays almost anything, no codecs needed.`, color: `#FF8800`,
            install: { url: `https://example.com/vlc.exe`, sha256: `0`.repeat(64), version: `3.0.21`, type: `exe`, silentArgs: [`/S`], sizeMB: 42 },
            local: verdict(`works`, `works`, `cpu`),
        }),
        catalogEntry({
            id: `audacity`, name: `Audacity`, kind: `app`, category: `Media`,
            summary: `Record and edit audio.`, color: `#F5B800`,
            install: { url: `https://example.com/audacity.msi`, sha256: `0`.repeat(64), version: `3.6.4`, type: `msi`, sizeMB: 14 },
            local: untested,
        }),
        catalogEntry({
            id: `git`, name: `Git`, kind: `app`, category: `Development`,
            summary: `Version control for the command line and GUIs.`, color: `#F05133`, winget: `Git.Git`,
            install: { url: `https://example.com/git.exe`, sha256: `0`.repeat(64), version: `2.47.0`, type: `exe`, silentArgs: [`/VERYSILENT`, `/SUPPRESSMSGBOXES`, `/NORESTART`], sizeMB: 60 },
            local: verdict(`blocked`, `needs-gpu`, `cpu`, { kind: `device`, device: `device-jurek`, label: `Jurek's PC` }),
        }),
        catalogEntry({
            id: `old-tool`, name: `Old Tool`, kind: `app`, category: `Development`,
            summary: `Needs the Windows layer this sandbox does not have yet.`, color: `#6B7280`,
            local: verdict(`blocked`, `no-wine`, `cpu`, { kind: `environment` }),
        }),
        catalogEntry({
            id: `portal-2`, name: `Portal 2`, kind: `game`, category: `Games`, tier: `steam`, steamAppId: 620,
            summary: `Puzzles and portals, co-op or solo.`, color: `#F2B705`, requires: { gpu: true },
            community: { protondb: { tier: `platinum`, reports: 4200 }, deck: `verified` },
            local: verdict(`works`, `works`, `gpu`),
        }),
        catalogEntry({
            id: `cs2`, name: `Counter-Strike 2`, kind: `game`, category: `Games`, tier: `steam`, steamAppId: 730,
            summary: `The tactical shooter.`, color: `#DE9B35`, requires: { gpu: true }, antiCheat: `kernel`,
            community: { protondb: { tier: `borked`, reports: 9800 }, deck: `unsupported` },
            local: verdict(`blocked`, `anti-cheat`, `gpu`),
        }),
        catalogEntry({
            id: `baldurs-gate-3`, name: `Baldur's Gate 3`, kind: `game`, category: `Games`, tier: `steam`, steamAppId: 1086940,
            summary: `The award-winning RPG.`, color: `#C23B22`, requires: { gpu: true }, umuId: `umu-1086940`,
            community: { protondb: { tier: `gold`, reports: 31000 }, deck: `verified` },
            local: verdict(`blocked`, `needs-gpu`, `cpu`, { kind: `capability`, what: `gpu` }),
        }),
        catalogEntry({
            id: `hades`, name: `Hades`, kind: `game`, category: `Games`, tier: `proton`, umuId: `umu-1145360`,
            summary: `Escape the underworld, again and again.`, color: `#F4C430`, requires: { gpu: true },
            community: { protondb: { tier: `platinum`, reports: 15000 }, deck: `playable` },
            local: untested,
        }),
    ],
};

interface FixtureApp {
    name: string;
    title: string;
    catalogId?: string;
    color: string;
    entries: { id: string; name: string }[];
    running: { since: string; where: string } | null;
    windowClasses: string[];
    sizeBytes?: number;
    lastOpened?: string;
    rating?: string | undefined;
    lastResult?: { op: string; ok: boolean; at: string; message: string };
}

interface FixtureJob {
    id: string;
    kind: `install` | `steam` | `vm-create`;
    name: string;
    title: string;
    color: string;
    catalogId?: string;
    phase: string;
    progress?: { received: number; total?: number };
    interactive: boolean;
    windowClass?: string;
    startedAt: string;
    updatedAt: string;
    state: `running` | `done` | `failed`;
    error?: string;
}

const state = {
    host: { wine: true, screen: false, screenGpu: false, gpuRun: false, desktopRunning: true, vm: { gpu: false, noGpu: true }, freeMB: 48_211 },
    library: [
        {
            name: `notepad-plus-plus`, title: `Notepad++`, catalogId: `notepad-plus-plus`, color: `#90A959`,
            entries: [{ id: `start`, name: `Notepad++` }, { id: `exe`, name: `Notepad++ (portable)` }],
            running: { since: iso(12), where: `desktop` }, windowClasses: [`notepad++.exe`, `notepad`],
            sizeBytes: 24_300_000, lastOpened: iso(12), rating: `up`,
        },
        {
            name: `7zip`, title: `7-Zip`, catalogId: `7zip`, color: `#E84141`,
            entries: [{ id: `exe`, name: `7-Zip File Manager` }],
            running: null, windowClasses: [`7zfm.exe`, `7zfm`], sizeBytes: 1_580_000,
        },
        {
            name: `gimp`, title: `GIMP`, catalogId: `gimp`, color: `#5C5543`,
            entries: [{ id: `exe`, name: `GIMP 3.0` }],
            running: null, windowClasses: [`gimp-3.0.exe`, `gimp`], sizeBytes: 293_000_000,
            lastResult: { op: `run`, ok: false, at: iso(60 * 5), message: `GIMP exited with code 1 on startup.` }, rating: `down`,
        },
    ] as FixtureApp[],
    jobs: [
        {
            id: `job-inkscape`, kind: `install`, name: `inkscape`, title: `Inkscape`, color: `#E74646`, catalogId: `inkscape`,
            phase: `installer`, interactive: true, windowClass: `inkscape-1.4.2-setup.exe`,
            startedAt: iso(4), updatedAt: iso(1), state: `running`,
        },
        {
            id: `job-vlc`, kind: `install`, name: `vlc`, title: `VLC media player`, color: `#FF8800`, catalogId: `vlc`,
            phase: `download`, progress: { received: 176_000_000, total: 400_000_000 }, interactive: false,
            startedAt: iso(2), updatedAt: iso(0), state: `running`,
        },
        {
            id: `job-audacity`, kind: `install`, name: `audacity`, title: `Audacity`, color: `#F5B800`, catalogId: `audacity`,
            phase: `failed`, interactive: false, startedAt: iso(60 * 26), updatedAt: iso(60 * 25), state: `failed`,
            error: `The download failed: the mirror answered 404.`,
        },
    ] as FixtureJob[],
    steam: {
        installed: true,
        running: true,
        games: [
            {
                appId: 4000, name: `Portal 2`, installDir: `Portal 2`, sizeBytes: 8_500_000_000, state: `installed`,
                lastPlayed: iso(60 * 30), protondb: { tier: `platinum`, reports: 4200 }, catalogId: `portal-2`,
                local: verdict(`works`, `works`, `gpu`),
            },
            {
                appId: 730, name: `Counter-Strike 2`, installDir: `Counter-Strike Global Offensive`, sizeBytes: 42_000_000_000,
                state: `installed`, lastPlayed: iso(60 * 24 * 3), protondb: { tier: `borked`, reports: 9800 }, catalogId: `cs2`,
                local: verdict(`blocked`, `anti-cheat`, `gpu`),
            },
            {
                appId: 1086940, name: `Baldur's Gate 3`, installDir: `Baldurs Gate 3`, sizeBytes: 122_000_000_000,
                state: `updating`, protondb: { tier: `gold`, reports: 31_000 }, catalogId: `baldurs-gate-3`,
                local: verdict(`blocked`, `needs-gpu`, `cpu`, { kind: `capability`, what: `gpu` }),
            },
        ],
    },
    vm: { ready: { gpu: false, noGpu: true }, vms: [{ name: `windows-11`, state: `stopped`, gpu: false }] },
    devices: [{ id: `device-jurek`, label: `Jurek's PC` }],
};

let jobSeq = 0;
const slug = (name: string): string =>
    name.toLowerCase().replace(/[^a-z0-9]+/g, `-`).replace(/^-|-$/g, ``) || `app`;

// One /state read is one tick of the jobs' status files: a download grows, a verify finishes into an install, and a
// finished install lands its app in the library.
const tick = (): void => {
    for (const job of state.jobs) {
        if (job.state !== `running`) {
            continue;
        }
        job.updatedAt = new Date().toISOString();
        if (job.phase === `download` && job.progress?.total !== undefined) {
            job.progress.received = Math.min(job.progress.total, job.progress.received + 9_000_000);
            if (job.progress.received >= job.progress.total) {
                job.phase = `installer`;
                job.interactive = false;
            }
        } else if (job.phase === `installer` && !job.interactive) {
            job.phase = `done`;
            job.state = `done`;
            const app: FixtureApp = {
                name: job.name, title: job.title, color: job.color,
                entries: [{ id: `exe`, name: job.title }], running: null,
                windowClasses: [job.name, `${job.name}.exe`],
            };
            if (job.catalogId !== undefined) {
                app.catalogId = job.catalogId;
            }
            state.library.push(app);
        }
    }
};

const entryNamed = (id: string): { name: string; color: string; catalogId?: string } | undefined => {
    const found = (catalog.entries as Record<string, unknown>[]).find((entry) => entry[`id`] === id);
    return found === undefined ? undefined : (found as { name: string; color: string; catalogId?: string });
};

const body = async (context: RawContext): Promise<Record<string, unknown>> => (await context.request.json()) as Record<string, unknown>;

export const windowsAppsBackend = {
    [`GET ${APPS}/state`]: (): Response => {
        tick();
        return json(state);
    },
    [`GET ${APPS}/catalog`]: (): Response => json(catalog),
    [`POST ${APPS}/install`]: async (context: RawContext): Promise<Response> => {
        const input = await body(context);
        const catalogId = typeof input[`catalogId`] === `string` ? input[`catalogId`] : undefined;
        const path = typeof input[`path`] === `string` ? input[`path`] : undefined;
        const found = catalogId === undefined ? undefined : entryNamed(catalogId);
        const name = catalogId !== undefined ? slug(found?.name ?? catalogId) : slug((path ?? `app`).split(`/`).pop() ?? `app`);
        const job: FixtureJob = {
            id: `job-${++jobSeq}`, kind: `install`, name,
            title: found?.name ?? name, color: found?.color ?? `#6B7280`, ...(catalogId === undefined ? {} : { catalogId }),
            phase: `download`, progress: { received: 4_000_000, total: 120_000_000 }, interactive: false,
            startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: `running`,
        };
        state.jobs.unshift(job);
        return json({ job });
    },
    [`POST ${APPS}/jobs/cancel`]: async (context: RawContext): Promise<Response> => {
        const { id } = await body(context);
        const job = state.jobs.find((entry) => entry[`id`] === id);
        if (job !== undefined) {
            job.state = `failed`;
            job.phase = `failed`;
            job.error = `Cancelled.`;
        }
        return json({ ok: true });
    },
    [`POST ${APPS}/jobs/dismiss`]: async (context: RawContext): Promise<Response> => {
        const { id } = await body(context);
        state.jobs = state.jobs.filter((entry) => entry.id !== id);
        return json({ ok: true });
    },
    [`POST ${APPS}/launch`]: async (context: RawContext): Promise<Response> => {
        const { name } = await body(context);
        const app = state.library.find((entry) => entry.name === name);
        if (app?.running != null) {
            return json({ where: app.running.where, needsDesktop: false });
        }
        return json({ where: `desktop`, needsDesktop: false });
    },
    [`POST ${APPS}/stop`]: async (context: RawContext): Promise<Response> => {
        const { name } = await body(context);
        const app = state.library.find((entry) => entry.name === name);
        if (app !== undefined) {
            app.running = null;
        }
        return json({ ok: true });
    },
    [`POST ${APPS}/remove`]: async (context: RawContext): Promise<Response> => {
        const { name } = await body(context);
        state.library = state.library.filter((entry) => entry.name !== name);
        return json({ ok: true });
    },
    [`POST ${APPS}/rate`]: async (context: RawContext): Promise<Response> => {
        const { name, value } = await body(context);
        const app = state.library.find((entry) => entry.name === name);
        if (app !== undefined) {
            app.rating = value === `up` || value === `down` ? value : undefined;
        }
        return json({ ok: true });
    },
    [`POST ${APPS}/fix`]: async (): Promise<Response> => json({ conversationId: `conv-apps-fix` }),
    [`POST ${APPS}/steam/install`]: (): Response => {
        const job: FixtureJob = {
            id: `job-steam`, kind: `steam`, name: `steam`, title: `Steam`, color: `#1B2838`,
            phase: `download`, progress: { received: 12_000_000, total: 2_400_000_000 }, interactive: false,
            startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: `running`,
        };
        state.jobs.unshift(job);
        return json({ job });
    },
    [`POST ${APPS}/steam/open`]: (): Response => json({ where: `desktop`, needsDesktop: false }),
    [`POST ${APPS}/steam/play`]: (): Response => json({ where: `desktop`, needsDesktop: false }),
    [`POST ${APPS}/vm`]: async (context: RawContext): Promise<Response> => {
        const { action, gpu } = await body(context);
        const machine = state.vm.vms[0];
        if (action === `start` && machine !== undefined) {
            machine.state = `running`;
        } else if (action === `stop` && machine !== undefined) {
            machine.state = `stopped`;
        } else if (action === `create`) {
            state.vm.vms.push({ name: `windows-11-gpu`, state: `creating`, gpu: gpu === true });
            const job: FixtureJob = {
                id: `job-vm`, kind: `vm-create`, name: `windows-11-gpu`, title: `Windows VM`, color: `#4C8DFF`,
                phase: `build`, interactive: false,
                startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), state: `running`,
            };
            state.jobs.unshift(job);
            return json({ job });
        }
        if (action === `display`) {
            return json({ launch: { where: `desktop`, needsDesktop: false } });
        }
        return json({ ok: true });
    },
    [`POST ${APPS}/device-install`]: async (): Promise<Response> => json({ conversationId: `conv-device-install` }),
} satisfies Readonly<Record<string, (context: RawContext) => Response | Promise<Response>>>;
