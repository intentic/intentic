import { STATE_DIR } from "@intentic/constants";
import type { PlaceBun } from "../bun.js";
import { fetchAdapter, harnessState } from "../engines.js";
import { HARNESSES, type HarnessSpec } from "../harnesses.js";
import type { PlaceHost } from "../place.js";

// How each fetchable harness is found and started in one place, against a place made of a PATH and a disk: on PATH, not
// there yet, and fetched. Gemini CLI's own program is fetched the way the adapters are and started with its protocol
// argument both ways; Claude Code's and Codex's adapters take none.

const HOME = `/home/ada`;

interface Place {
    readonly host: PlaceHost;
    // Every argv the place ran, and every file written whole.
    readonly ran: (readonly string[])[];
    readonly written: Map<string, string>;
}

// The Bun a compiled file server has on this computer's own side: fetched by the first harness that has to be.
const BUN = `${HOME}/${STATE_DIR}/engines/host-agents/bun/1.5.0/bun`;
const fetchedBun = (here: boolean): PlaceBun => {
    let program = here ? BUN : undefined;
    return {
        program: () => Promise.resolve(program),
        fetch: () => {
            program = BUN;
            return Promise.resolve(BUN);
        },
    };
};

const place = (key: string, onPath: Readonly<Record<string, string>>, files: readonly string[] = [], bun?: PlaceBun): Place => {
    const ran: (readonly string[])[] = [];
    const written = new Map<string, string>();
    const disk = new Set(files);
    const host: PlaceHost = {
        key,
        platform: `linux`,
        arch: `x64`,
        home: () => Promise.resolve(HOME),
        which: (bin) => Promise.resolve(onPath[bin]),
        bun,
        exists: (path) => Promise.resolve(disk.has(path) || written.has(path)),
        join: (...parts) => parts.join(`/`),
        mkdirs: () => Promise.resolve(),
        write: (path, text) => {
            written.set(path, text);
            return Promise.resolve();
        },
        spawn: () => Promise.reject(new Error(`nothing is started in this place`)),
        run: (argv) => {
            ran.push(argv);
            return Promise.resolve({ code: 0, stdout: ``, stderr: `` });
        },
    };
    return { host, ran, written };
};

const harness = (id: string): HarnessSpec => {
    const found = HARNESSES.find((spec) => spec.id === id);
    if (found === undefined) {
        throw new Error(`no harness ${id}`);
    }
    return found;
};

// The folder a version is fetched into, and what a finished fetch leaves there: its mark and its entry.
const engine = (id: string, version: string): string => `${HOME}/${STATE_DIR}/engines/host-agents/${id}/${version}`;
const fetched = (id: string, version: string, ...entry: string[]) => {
    const mark = `${engine(id, version)}/.fetched`;
    const program = [engine(id, version), `node_modules`, ...entry].join(`/`);
    return { mark, entry: program, files: [mark, program] };
};

const GEMINI_ENTRY = [`@google`, `gemini-cli`, `bundle`, `gemini.js`];
const GEMINI_VERSION = `0.72.1`;

describe(`Gemini CLI`, () => {
    const gemini = harness(`gemini`);

    it(`pins the package, its entry and its protocol argument`, () => {
        expect(gemini.cli).toBeUndefined();
        expect(gemini.adapter).toMatchObject({ pkg: `@google/gemini-cli`, version: GEMINI_VERSION, bin: `gemini`, args: [`--acp`] });
    });

    it(`starts one already on PATH in its protocol mode`, async () => {
        const { host } = place(`wsl:arch`, { gemini: `/usr/bin/gemini`, node: `/usr/bin/node`, npm: `/usr/bin/npm` });
        expect(await harnessState(host, gemini)).toEqual({ state: `ready`, launch: { argv: [`/usr/bin/gemini`, `--acp`], env: {}, source: `path` } });
    });

    it(`can be fetched where it is not on PATH and something runs scripts and fetches packages`, async () => {
        const { host } = place(`wsl:arch`, { node: `/usr/bin/node`, npm: `/usr/bin/npm` });
        expect(await harnessState(host, gemini)).toEqual({ state: `fetchable` });
    });

    it(`is missing, saying why, where nothing could run it`, async () => {
        const { host } = place(`wsl:arch`, { npm: `/usr/bin/npm` });
        expect(await harnessState(host, gemini)).toEqual({ state: `missing`, why: `Gemini CLI needs Node.js here to run. Install Node.js, then try again.` });
    });

    it(`fetches the pinned version once and then runs its entry with the place's Node and its protocol argument`, async () => {
        // The package's files are what npm leaves; the mark is written by the fetch itself, last.
        const { mark, entry } = fetched(`gemini`, GEMINI_VERSION, ...GEMINI_ENTRY);
        const at = place(`wsl:arch`, { node: `/usr/bin/node`, npm: `/usr/bin/npm` }, [entry]);
        expect(await harnessState(at.host, gemini)).toEqual({ state: `fetchable` });
        await fetchAdapter(at.host, gemini, () => undefined);
        expect(at.ran).toEqual([[`/usr/bin/npm`, `install`, `--no-audit`, `--no-fund`, `--no-package-lock`, `@google/gemini-cli@${GEMINI_VERSION}`]]);
        expect(at.written.get(mark)).toBe(`@google/gemini-cli@${GEMINI_VERSION}\n`);
        expect(entry).toBe(`${engine(`gemini`, GEMINI_VERSION)}/node_modules/@google/gemini-cli/bundle/gemini.js`);
        expect(await harnessState(at.host, gemini)).toEqual({ state: `ready`, launch: { argv: [`/usr/bin/node`, entry, `--acp`], env: {}, source: `fetched` } });
    });

    it(`is fetched and run by the Bun fetched for it on this computer's own side, where there is no Node`, async () => {
        const { entry } = fetched(`gemini`, GEMINI_VERSION, ...GEMINI_ENTRY);
        const at = place(`native`, {}, [entry], fetchedBun(false));
        expect(await harnessState(at.host, gemini)).toEqual({ state: `fetchable` });
        await fetchAdapter(at.host, gemini, () => undefined);
        expect(at.ran).toEqual([[BUN, `add`, `--exact`, `@google/gemini-cli@${GEMINI_VERSION}`]]);
        // Never the reader's project's own `.env`, which Bun would read from the folder it starts in and Node does not.
        expect(await harnessState(at.host, gemini)).toEqual({ state: `ready`, launch: { argv: [BUN, `--no-env-file`, entry, `--acp`], env: {}, source: `fetched` } });
    });

    it(`is fetched by that Bun and run by the reader's Node where there is one`, async () => {
        const { entry } = fetched(`gemini`, GEMINI_VERSION, ...GEMINI_ENTRY);
        const at = place(`native`, { node: `/usr/bin/node`, npm: `/usr/bin/npm` }, [entry], fetchedBun(false));
        await fetchAdapter(at.host, gemini, () => undefined);
        expect(at.ran.map(([program]) => program)).toEqual([BUN]);
        expect(await harnessState(at.host, gemini)).toEqual({ state: `ready`, launch: { argv: [`/usr/bin/node`, entry, `--acp`], env: {}, source: `fetched` } });
    });

    it(`asks to be set up again where it was fetched and nothing here runs it any more`, async () => {
        const { files } = fetched(`gemini`, GEMINI_VERSION, ...GEMINI_ENTRY);
        expect(await harnessState(place(`native`, {}, files, fetchedBun(false)).host, gemini)).toEqual({ state: `fetchable` });
        expect((await harnessState(place(`native`, {}, files, fetchedBun(true)).host, gemini)).state).toBe(`ready`);
    });
});

describe(`the adapters, unchanged`, () => {
    const claude = harness(`claude`);
    const codex = harness(`codex`);
    const claudeVersion = claude.adapter?.version ?? ``;
    const codexVersion = codex.adapter?.version ?? ``;

    it(`start an adapter found on PATH with no arguments`, async () => {
        const { host } = place(`wsl:arch`, { "claude-agent-acp": `/usr/bin/claude-agent-acp`, "codex-acp": `/usr/bin/codex-acp` });
        expect(await harnessState(host, claude)).toEqual({ state: `ready`, launch: { argv: [`/usr/bin/claude-agent-acp`], env: {}, source: `path` } });
        expect(await harnessState(host, codex)).toEqual({ state: `ready`, launch: { argv: [`/usr/bin/codex-acp`], env: {}, source: `path` } });
    });

    it(`start a fetched adapter's script with Node and its program by itself, with no arguments`, async () => {
        const claudeFiles = fetched(`claude`, claudeVersion, `@agentclientprotocol`, `claude-agent-acp`, `dist`, `index.js`);
        const codexFiles = fetched(`codex`, codexVersion, `@zed-industries`, `codex-acp-linux-x64`, `bin`, `codex-acp`);
        const { host } = place(`wsl:arch`, { node: `/usr/bin/node`, npm: `/usr/bin/npm` }, [...claudeFiles.files, ...codexFiles.files]);
        expect(await harnessState(host, claude)).toEqual({ state: `ready`, launch: { argv: [`/usr/bin/node`, claudeFiles.entry], env: {}, source: `fetched` } });
        expect(await harnessState(host, codex)).toEqual({ state: `ready`, launch: { argv: [codexFiles.entry], env: {}, source: `fetched` } });
    });

    it(`need Node only for a script: with npm alone Codex can be fetched and Claude Code cannot run`, async () => {
        const { host } = place(`wsl:arch`, { npm: `/usr/bin/npm` });
        expect(await harnessState(host, codex)).toEqual({ state: `fetchable` });
        expect((await harnessState(host, claude)).state).toBe(`missing`);
    });
});
