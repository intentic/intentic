import { STATE_DIR } from "@intentic/constants";
import type { AdapterSpec, HarnessSpec } from "./harnesses.js";
import type { PlaceHost } from "./place.js";

// HOW ONE HARNESS IS STARTED IN ONE PLACE: its own program on PATH, its adapter on PATH, or the adapter this package
// fetched (Gemini CLI's "adapter" is its own program, fetched the same way). Looked for again on every start rather
// than remembered, since a reader installs and removes these in a terminal this process never sees.

// What starts a harness's ACP process: its argv, run with no shell, and the variables laid over the place's own.
export interface HarnessLaunch {
    readonly argv: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    // Where it came from, for the words a card says about it.
    readonly source: `path` | `fetched`;
}

// How a harness stands in a place before anything is started.
export type HarnessState =
    | { readonly state: `ready`; readonly launch: HarnessLaunch }
    // Its adapter can be fetched; nothing of it is here yet.
    | { readonly state: `fetchable` }
    // Nothing here runs it and nothing can be fetched: the reader installs the harness themselves.
    | { readonly state: `missing`; readonly why: string };

// What runs a script there: the place's own Node, else the Bun fetched for it (bun.ts). Bun is told to leave alone the
// `.env` of the folder it starts in, which is the reader's project: Node reads none, and a key meant for the project
// would sign the agent in as something else.
const scriptRuntime = async (host: PlaceHost): Promise<readonly string[] | undefined> => {
    const node = await host.which(`node`);
    if (node !== undefined) {
        return [node];
    }
    const bun = await host.bun?.program();
    return bun === undefined ? undefined : [bun, `--no-env-file`];
};

// The folder one adapter version is fetched into, under the reader's home in that place.
const engineDir = async (host: PlaceHost, harness: string, adapter: AdapterSpec): Promise<string> =>
    host.join(await host.home(), STATE_DIR, `engines`, `host-agents`, harness, adapter.version);

// Written last, so a fetch that was cut short is never read as an adapter.
const FETCHED_MARK = `.fetched`;

const fetchedLaunch = async (host: PlaceHost, harness: HarnessSpec, adapter: AdapterSpec): Promise<HarnessLaunch | undefined> => {
    const dir = await engineDir(host, harness.id, adapter);
    if (!(await host.exists(host.join(dir, FETCHED_MARK)))) {
        return undefined;
    }
    const entry = adapter.entry(host);
    const program = host.join(dir, `node_modules`, ...entry.path);
    if (!(await host.exists(program))) {
        return undefined;
    }
    const args = adapter.args ?? [];
    if (entry.kind === `program`) {
        return { argv: [program, ...args], env: {}, source: `fetched` };
    }
    const runtime = await scriptRuntime(host);
    return runtime === undefined ? undefined : { argv: [...runtime, program, ...args], env: {}, source: `fetched` };
};

// Shares `home`, `which`, `exists` and `bun.program` within a single lookup pass so shared runtimes (`node`, `npm`,
// `bun`) and repeated probes are asked once instead of per harness.
const memoizedHost = (
    host: PlaceHost,
    prewarmed?: { readonly bins: ReadonlyMap<string, string | undefined>; readonly files: ReadonlyMap<string, boolean> },
): PlaceHost => {
    let home: Promise<string> | undefined;
    let bunProgram: Promise<string | undefined> | undefined;
    const bins = new Map<string, Promise<string | undefined>>();
    const files = new Map<string, Promise<boolean>>();
    if (prewarmed !== undefined) {
        for (const [bin, found] of prewarmed.bins) {
            bins.set(bin, Promise.resolve(found));
        }
        for (const [file, exists] of prewarmed.files) {
            files.set(file, Promise.resolve(exists));
        }
    }
    const bun =
        host.bun === undefined
            ? undefined
            : {
                  ...host.bun,
                  program: () => {
                      bunProgram ??= host.bun!.program();
                      return bunProgram;
                  },
              };
    return {
        ...host,
        bun,
        home: () => {
            home ??= host.home();
            return home;
        },
        which: (bin) => {
            let pending = bins.get(bin);
            if (pending === undefined) {
                pending = host.which(bin);
                bins.set(bin, pending);
            }
            return pending;
        },
        exists: (path) => {
            let pending = files.get(path);
            if (pending === undefined) {
                pending = host.exists(path);
                files.set(path, pending);
            }
            return pending;
        },
    };
};

// Where a host supports batch probing (WSL), fetches every executable and adapter file check in one shell round-trip.
const prepareHost = async (host: PlaceHost, harnesses: readonly HarnessSpec[]): Promise<PlaceHost> => {
    const scoped = memoizedHost(host);
    if (host.probe === undefined) {
        return scoped;
    }
    const binSet = new Set<string>();
    const fileSet = new Set<string>();
    let needsNode = false;
    let needsNpm = false;
    for (const harness of harnesses) {
        if (harness.adapter !== undefined) {
            binSet.add(harness.adapter.bin);
            const entry = harness.adapter.entry(host);
            if (entry.kind === `script`) {
                needsNode = true;
            }
            if (host.bun === undefined) {
                needsNpm = true;
            }
            const dir = await engineDir(scoped, harness.id, harness.adapter);
            fileSet.add(host.join(dir, FETCHED_MARK));
            fileSet.add(host.join(dir, `node_modules`, ...entry.path));
        }
        if (harness.cli !== undefined) {
            binSet.add(harness.cli.bin);
        }
    }
    if (needsNode) {
        binSet.add(`node`);
    }
    if (needsNpm) {
        binSet.add(`npm`);
    }
    const prewarmed = await host.probe([...binSet], [...fileSet]);
    return memoizedHost(scoped, prewarmed);
};

const evaluateHarness = async (host: PlaceHost, harness: HarnessSpec): Promise<HarnessState> => {
    const { adapter, cli } = harness;
    if (adapter !== undefined) {
        const onPath = await host.which(adapter.bin);
        if (onPath !== undefined) {
            return { state: `ready`, launch: { argv: [onPath, ...(adapter.args ?? [])], env: {}, source: `path` } };
        }
        const fetched = await fetchedLaunch(host, harness, adapter);
        if (fetched !== undefined) {
            return { state: `ready`, launch: fetched };
        }
    }
    if (cli !== undefined) {
        const onPath = await host.which(cli.bin);
        if (onPath !== undefined) {
            return { state: `ready`, launch: { argv: [onPath, ...cli.args], env: {}, source: `path` } };
        }
    }
    if (adapter === undefined) {
        return { state: `missing`, why: `${harness.label} isn't installed on this computer.` };
    }
    // A script adapter needs something to run it; a program needs only fetching. Bun does both, and is itself fetched.
    if (host.bun === undefined && adapter.entry(host).kind === `script` && (await scriptRuntime(host)) === undefined) {
        return { state: `missing`, why: `${harness.label} needs Node.js here to run. Install Node.js, then try again.` };
    }
    return host.bun === undefined && (await host.which(`npm`)) === undefined
        ? { state: `missing`, why: `${harness.label} can't be set up here: there is no npm to fetch it with. Install Node.js, then try again.` }
        : { state: `fetchable` };
};

export const harnessState = async (host: PlaceHost, harness: HarnessSpec): Promise<HarnessState> =>
    evaluateHarness(await prepareHost(host, [harness]), harness);

/** Evaluates every harness in `harnesses`, sharing runtime/home lookups and using one batch probe where the host offers it. */
export const harnessStates = async (
    host: PlaceHost,
    harnesses: readonly HarnessSpec[],
): Promise<readonly { readonly harness: HarnessSpec; readonly standing: HarnessState }[]> => {
    const scoped = await prepareHost(host, harnesses);
    return Promise.all(harnesses.map(async (harness) => ({ harness, standing: await evaluateHarness(scoped, harness) })));
};

/**
 * Finds the first ready harness in `harnesses`, or returns the state of `fallback` when none are ready.
 * On hosts without batch probing, stops as soon as a ready harness is found instead of probing every harness after it.
 */
export const firstReadyHarness = async (
    host: PlaceHost,
    harnesses: readonly HarnessSpec[],
    fallbackId: string,
): Promise<{ readonly harness: HarnessSpec; readonly standing: HarnessState } | undefined> => {
    if (host.probe !== undefined) {
        const all = await harnessStates(host, harnesses);
        return all.find(({ standing }) => standing.state === `ready`) ?? all.find(({ harness }) => harness.id === fallbackId);
    }
    const scoped = memoizedHost(host);
    let fallback: { readonly harness: HarnessSpec; readonly standing: HarnessState } | undefined;
    for (const harness of harnesses) {
        const standing = await evaluateHarness(scoped, harness);
        if (standing.state === `ready`) {
            return { harness, standing };
        }
        if (harness.id === fallbackId) {
            fallback = { harness, standing };
        }
    }
    return fallback;
};

// What fetches a package there: Bun on this process's own side, itself fetched the first time, else the place's npm.
const fetcher = async (host: PlaceHost, onLine: (line: string) => void): Promise<((spec: string) => readonly string[]) | undefined> => {
    if (host.bun !== undefined) {
        const bun = await host.bun.fetch(onLine);
        return (spec) => [bun, `add`, `--exact`, spec];
    }
    const npm = await host.which(`npm`);
    return npm === undefined ? undefined : (spec) => [npm, `install`, `--no-audit`, `--no-fund`, `--no-package-lock`, spec];
};

const FETCH_LIMIT_MS = 10 * 60_000;

/** Fetches a harness's adapter into its folder. Throws with words a card can show when it cannot. */
export const fetchAdapter = async (host: PlaceHost, harness: HarnessSpec, onLine: (line: string) => void, signal?: AbortSignal): Promise<void> => {
    const { adapter } = harness;
    if (adapter === undefined) {
        throw new Error(`${harness.label} isn't something Intentic can set up: install it yourself, then try again.`);
    }
    const fetch = await fetcher(host, onLine);
    if (fetch === undefined) {
        throw new Error(`There is no npm here to fetch ${harness.label} with. Install Node.js, then try again.`);
    }
    const dir = await engineDir(host, harness.id, adapter);
    await host.mkdirs(dir);
    await host.write(host.join(dir, `package.json`), `${JSON.stringify({ name: `intentic-host-agent-${harness.id}`, private: true }, null, 2)}\n`);
    const ran = await host.run(fetch(`${adapter.pkg}@${adapter.version}`), { cwd: dir, timeoutMs: FETCH_LIMIT_MS, signal, onLine });
    if (ran.code !== 0) {
        const said = (ran.stderr.trim() || ran.stdout.trim()).split(`\n`).slice(-4).join(`\n`);
        throw new Error(`Fetching ${harness.label} failed${said === `` ? `.` : `: ${said}`}`);
    }
    await host.write(host.join(dir, FETCHED_MARK), `${adapter.pkg}@${adapter.version}\n`);
};
