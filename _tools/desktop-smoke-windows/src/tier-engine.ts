// Tier 4: Intentic's own container engine (a dockerd in a WSL distro of ours, _hosts/ic/engine) on this Windows machine,
// beside the Docker Desktop the other tiers use. Installed from the rootfs this checkout built; a port a container
// publishes on 127.0.0.1 reached from Windows, which is what every sandbox's local address rides on and what WSL's
// mirrored networking broke until the engine's keeper learned of it (2026-10-09); and, on a deep run, a sandbox made on
// Docker Desktop, moved onto the engine with its files and back again. ic runs with a home, a disk and a distro of the
// tier's own (engine.ts), so nothing here touches this runner's own ~/.intentic, a real engine, or the Run key.

import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INGRESS_URL, PLATFORM_URL_UNREACHABLE, SANDBOX_GRANT } from "./constants.js";
import { ENGINE_CONNECT_TOKEN, ENGINE_SANDBOX_HOSTNAME, engineDockerOf, engineStatusOf, isolatedEnv, moveLines } from "./engine.js";
import { readEngineIsolation } from "./engine-isolation.js";
import { engineDockerContext } from "./engine-docker-context.js";
import type { Harness } from "./harness.js";
import { sandboxContainerName } from "./parse.js";
import { dockerDesktopReachable, sandboxHealth } from "./probe.js";
import { type RunResult, run } from "./run.js";

export interface EngineTierOptions {
    /** ic.exe built from this checkout. */
    readonly icBin: string;
    /** intentic-engine-<version>-x86_64.tar.gz built from this checkout (`build-intentic-engine.sh`). */
    readonly tarball: string;
    readonly sandboxImage: string;
    readonly webOrigin: string;
    /** engined-<version>-x86_64.tar.gz (`build-engined.sh`): with it, the moved sandbox also crosses to engined and back. */
    readonly engined: string | undefined;
    /** The deep run's part: a sandbox moved onto the engine and back. Minutes, since the sandbox image crosses once. */
    readonly move: boolean;
}

/** Where the tier's isolated home and the engine's disk live; removed at the start and the end. */
export const ENGINE_ROOT = join(tmpdir(), `intentic-engine-smoke`);

const WEB = `intentic-engine-smoke-web`;
const WEB_IMAGE = `nginx:alpine`;
const WEB_PORT = 18_099;
const MARKER = `${WORKSPACE_ROOT}/intentic-engine-smoke.txt`;
const INSTALL_MS = 15 * 60_000;
const CONNECT_MS = 30 * 60_000;
const MOVE_MS = 40 * 60_000;

const said = (result: RunResult): string => `${result.stdout}\n${result.stderr}`.trim();

/** The status code a GET of `url` answers with from Windows itself, or undefined when nothing answered. */
const httpStatus = async (url: string): Promise<number | undefined> => {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
        return response.status;
    } catch {
        // allow(silent-catch): a refused or timed-out GET is what "nothing answered" means; the caller polls again.
        return undefined;
    }
};

const engineTierIsolated = async (harness: Harness, move: boolean, env: Record<string, string> = {}): Promise<boolean> => {
    try {
        const isolation = await readEngineIsolation(ENGINE_ROOT, env);
        if (isolation.homeUsers.length > 0 || (move && isolation.unexpected.length > 0)) {
            harness.fail(`the engine tier needs an isolated Windows test host`,
                `Other sandboxes: ${isolation.unexpected.join(`, `)}. Containers using its temporary home: ${isolation.homeUsers.join(`, `)}. Preserve their original keys and use a clean test host.`);
            return false;
        }
    } catch (error) {
        harness.fail(`could not verify the engine tier's isolation`, String(error));
        return false;
    }
    return true;
};

const engineInputsReady = async (harness: Harness, options: EngineTierOptions): Promise<boolean> => {
    harness.section(`what this tier runs`);
    for (const [what, path] of [
        [`ic.exe`, options.icBin],
        [`the engine's rootfs`, options.tarball],
        ...(options.engined === undefined ? [] : [[`engined`, options.engined] as const]),
    ] as const) {
        if (!existsSync(path)) {
            harness.fail(`no ${what} at ${path}`, `The Windows build job puts both into the artifact this workflow downloads.`);
            return false;
        }
    }
    harness.pass(`ic.exe and the engine's rootfs from this checkout are here`);
    // Check every real container's mounts before creating or removing the temporary home. The move's inventory
    // is checked again through its fixture-only Docker context below.
    return engineTierIsolated(harness, false);
};

// The move carries a sandbox from Docker Desktop to the engine and back, so a runner with only Intentic's engine (jurek)
// has nothing to move from. The move stands down there, saying why, and the rest of the tier still runs.
const moveHasDockerDesktop = async (harness: Harness): Promise<boolean> => {
    if (await dockerDesktopReachable()) {
        return true;
    }
    harness.section(`moved onto Intentic's engine and back: stood down, no Docker Desktop answers on this runner`);
    harness.pass(`the move starts from Docker Desktop; install, publish and removal still run below`);
    return false;
};

export const runEngineTier = async (harness: Harness, options: EngineTierOptions): Promise<void> => {
    if (!await engineInputsReady(harness, options)) {
        return;
    }
    rmSync(ENGINE_ROOT, { recursive: true, force: true });
    mkdirSync(ENGINE_ROOT, { recursive: true });
    const env = isolatedEnv(ENGINE_ROOT, options.tarball);
    if (!options.move || !(await moveHasDockerDesktop(harness))) { await exerciseEngine(harness, { ...options, move: false }, env); return; }
    const context = await engineDockerContext(ENGINE_ROOT);
    try {
        const scoped = { ...env, ...context.env };
        if (await engineTierIsolated(harness, true, scoped)) {
            await exerciseEngine(harness, options, scoped);
        }
    } finally { await context.close(); }
};

const exerciseEngine = async (harness: Harness, options: EngineTierOptions, env: Record<string, string>): Promise<void> => {
    // The PC this tier stands in for: one whose sandboxes run on Docker Desktop, which keeps them there until they are
    // moved (choice.rs). Its isolated home holds no record of them, so the steps that set up that PC say so (a new
    // setup elsewhere goes onto Intentic's engine); the moves themselves run without it.
    const asDockerDesktopPc = { ...env, IC_ENGINE: `docker-desktop` };
    const ic = async (args: readonly string[], timeoutMs: number, runEnv: Record<string, string> = env): Promise<RunResult> =>
        await run(options.icBin, args, { env: runEnv, timeoutMs });
    const status = async () => engineStatusOf((await ic([`engine`, `status`, `--json`], 60_000)).stdout);

    harness.section(`installed beside Docker Desktop`);
    const installed = await ic([`engine`, `install`], INSTALL_MS, asDockerDesktopPc);
    if (installed.code !== 0) {
        harness.fail(`ic engine install exited ${installed.code}`, said(installed));
        return;
    }
    harness.pass(`ic engine install finished`);
    const after = await status();
    if (after?.installed === true && after.running) {
        harness.pass(`the engine is installed and answers`);
    } else {
        harness.fail(`the engine is not running after its install`, JSON.stringify(after));
        return;
    }
    // Where this runner's sandboxes run on Docker Desktop, an install must leave them there (the record's `active` switch).
    if (await dockerDesktopReachable()) {
        if (after.engine === `dockerDesktop` && !after.active) {
            harness.pass(`installed beside Docker Desktop, it switched nothing: Docker Desktop's sandboxes stay reachable`);
        } else {
            harness.fail(`the install switched this PC's docker onto the new engine`, JSON.stringify(after));
        }
    }

    // Its own network namespace, so nothing of it shows in this runner's other distros, and its named pipe, which is
    // how docker reaches it at speed (TLS on TCP stays the fallback, so neither failing stops the tier).
    if (after.network === `isolated`) {
        harness.pass(`the engine runs in a network namespace of its own`);
    } else {
        harness.fail(`the engine runs in WSL's shared network (${after.network ?? `unknown`}): see /var/log/intentic-engine.log in its distro`);
    }
    if (after.pipe !== undefined) {
        harness.pass(`the engine is served on its named pipe (${after.pipe})`);
    } else {
        harness.fail(`no relay serves the engine's named pipe: docker reaches it over TCP only`, JSON.stringify(after));
    }

    harness.section(`a port published on 127.0.0.1 reaches Windows`);
    const recordPath = join(env[`USERPROFILE`] ?? ``, STATE_DIR, `engine`, `engine.json`);
    let record: string;
    try {
        record = readFileSync(recordPath, `utf8`);
    } catch (error) {
        harness.fail(`could not read the engine record at ${recordPath}`, String(error));
        return;
    }
    const engine = engineDockerOf(record);
    if (engine === undefined) {
        harness.fail(`the engine record does not say how to reach the engine`, record);
        return;
    }
    const docker = async (args: readonly string[], timeoutMs = 5 * 60_000): Promise<RunResult> =>
        await run(engine.docker, args, { env: { ...env, ...engine.env }, timeoutMs });
    await docker([`rm`, `-f`, WEB]);
    const web = await docker([`run`, `-d`, `--name`, WEB, `-p`, `127.0.0.1:${WEB_PORT}:80`, WEB_IMAGE]);
    if (web.code === 0) {
        harness.pass(`a container publishing 127.0.0.1:${WEB_PORT} runs on the engine`);
        await harness.untilTrue(
            30,
            `Windows reaches it at 127.0.0.1:${WEB_PORT}`,
            async () => (await httpStatus(`http://127.0.0.1:${WEB_PORT}/`)) === 200,
        );
        await updateLeavesContainersRunning(harness, docker, ic);
    } else {
        harness.fail(`the engine would not run ${WEB_IMAGE}`, said(web));
    }
    await docker([`rm`, `-f`, WEB]);

    await dataDiskOutlivesARestart(harness, docker, ic);

    if (options.move) {
        await moveBothWays(harness, { ic, status, docker, options, env: asDockerDesktopPc });
    }

    harness.section(`removed`);
    const removed = await ic([`engine`, `remove`, `--yes`], 5 * 60_000);
    if (removed.code === 0) {
        harness.pass(`ic engine remove took the engine away`);
    } else {
        harness.fail(`ic engine remove exited ${removed.code}`, said(removed));
    }
};

// `ic engine update` hands a running engine over to the next dockerd with its containers running (_hosts/ic/src/engine/
// in_order.rs). The web container has no restart policy, so an engine that ended it leaves it ended.
const updateLeavesContainersRunning = async (
    harness: Harness,
    docker: (args: readonly string[], timeoutMs?: number) => Promise<RunResult>,
    ic: (args: readonly string[], timeoutMs: number) => Promise<RunResult>,
): Promise<void> => {
    harness.section(`updated while it runs`);
    const state = () => docker([`inspect`, `-f`, `{{.State.Running}} {{.State.StartedAt}}`, WEB]);
    const before = await state();
    const updated = await ic([`engine`, `update`], 10 * 60_000);
    const after = await state();
    if (updated.code === 0 && after.stdout.startsWith(`true `) && after.stdout === before.stdout) {
        harness.pass(`ic engine update left a running container running`);
    } else {
        harness.fail(`a container did not run through \`ic engine update\``, `${said(updated)}\nbefore: ${said(before)}\nafter: ${said(after)}`);
        return;
    }
    await harness.untilTrue(
        30,
        `its published port answers after the update`,
        async () => (await httpStatus(`http://127.0.0.1:${WEB_PORT}/`)) === 200,
    );
};

// A new engine keeps Docker's data on an XFS disk of its own, where checkouts share their blocks (_hosts/ic/engine/rootfs/
// intentic-engine, THE DATA DISK). WSL ends a distro without unmounting anything in it, so what was written before a
// restart has to be there after one.
const dataDiskOutlivesARestart = async (
    harness: Harness,
    docker: (args: readonly string[], timeoutMs?: number) => Promise<RunResult>,
    ic: (args: readonly string[], timeoutMs: number) => Promise<RunResult>,
): Promise<void> => {
    harness.section(`its data disk`);
    const onVolume = (command: string) => docker([`run`, `--rm`, `-v`, `${WEB}-disk:/disk`, WEB_IMAGE, `sh`, `-c`, command]);
    const written = await onVolume(`echo kept > /disk/file && sync && grep " /disk " /proc/mounts`);
    if (/ \/disk xfs /u.test(written.stdout)) {
        harness.pass(`a volume on the new engine is on XFS`);
    } else {
        harness.fail(`a volume on the new engine is not on XFS: see /var/log/intentic-engine.log in its distro`, said(written));
    }
    const restarted = await ic([`engine`, `restart`], 5 * 60_000);
    const read = await onVolume(`cat /disk/file`);
    if (restarted.code === 0 && read.stdout.trim() === `kept`) {
        harness.pass(`the engine restarts onto the same disk`);
    } else {
        harness.fail(`what was written before \`ic engine restart\` is not there after it`, `${said(restarted)}\n${said(read)}`);
    }
    await docker([`volume`, `rm`, `-f`, `${WEB}-disk`]);
};

interface MoveContext {
    readonly ic: (args: readonly string[], timeoutMs: number) => Promise<RunResult>;
    readonly status: () => Promise<ReturnType<typeof engineStatusOf>>;
    readonly docker: (args: readonly string[], timeoutMs?: number) => Promise<RunResult>;
    readonly options: EngineTierOptions;
    readonly env: Record<string, string>;
}

interface MoveFixture {
    readonly container: string;
    readonly stamp: string;
    readonly keyCommand: readonly string[];
    readonly keyBefore: string;
}

const createMoveFixture = async (harness: Harness, context: MoveContext): Promise<MoveFixture | undefined> => {
    const { options } = context;
    const container = sandboxContainerName(ENGINE_SANDBOX_HOSTNAME);

    harness.section(`a sandbox on Docker Desktop`);
    // A home different from the engine's: the move must recover the mounted key rather than find its own home copy
    // (the desktop-windows failure on 2026-10-19). This also covers that case when run without the setup tier.
    const sandboxHome = join(ENGINE_ROOT, `sandbox-home`, STATE_DIR);
    mkdirSync(sandboxHome, { recursive: true });
    const connectEnv = {
        INTENTIC_HOME: sandboxHome,
        CONNECT_TOKEN: ENGINE_CONNECT_TOKEN,
        SANDBOX_GRANT,
        INGRESS_URL,
        SANDBOX_HOSTNAME: ENGINE_SANDBOX_HOSTNAME,
        SANDBOX_IMAGE: options.sandboxImage,
        PLATFORM_URL: PLATFORM_URL_UNREACHABLE,
        WEB_ORIGIN: options.webOrigin,
    };
    const made = await run(options.icBin, [`sandbox`, `connect`, `-y`], { env: { ...context.env, ...connectEnv }, timeoutMs: CONNECT_MS });
    if (made.code !== 0) {
        harness.fail(`ic sandbox connect exited ${made.code}`, said(made));
        return;
    }
    if ((await sandboxHealth(container)) === undefined) {
        harness.fail(`${container} does not answer /health on Docker Desktop`);
        return;
    }
    harness.pass(`${container} answers on Docker Desktop`);
    const keyCommand = [`exec`, container, `sh`, `-c`, `sha256sum "$INTENTIC_AT_REST_KEY_FILE"`] as const;
    const keyBefore = await run(`docker`, keyCommand);
    if (keyBefore.code !== 0 || keyBefore.stdout.trim() === ``) {
        harness.fail(`the sandbox's encryption key could not be read before the move`, keyBefore.stderr);
        return;
    }
    const stamp = `moved ${Date.now()}`;
    const wrote = await run(`docker`, [`exec`, container, `sh`, `-c`, `printf '%s' ${shellQuote(stamp)} > ${shellQuote(MARKER)}`]);
    if (wrote.code !== 0) {
        harness.fail(`could not write a file into the sandbox`, said(wrote));
        return;
    }
    return { container, stamp, keyCommand, keyBefore: keyBefore.stdout };
};

const assertOriginalKey = (harness: Harness, expected: string, received: RunResult, where: string): void => {
    if (received.code === 0 && received.stdout === expected) {
        harness.pass(`the sandbox ${where} mounts its original encryption key from the other home`);
    } else {
        harness.fail(`the sandbox ${where} does not mount its original encryption key`, received.stderr);
    }
};

// `ic engine daemon` changes what the engine runs and takes its sandboxes along (_hosts/ic/src/engine/moves/daemons.blood): the same
// container, its files and its key on the other daemon, reached from Windows as before.
const daemonBothWays = async (harness: Harness, { ic, docker }: MoveContext, fixture: MoveFixture, engined: string): Promise<void> => {
    const { container, stamp, keyCommand, keyBefore } = fixture;
    for (const [daemon, given] of [
        [`engined`, [`--from`, engined]],
        [`dockerd`, []],
    ] as const) {
        harness.section(`its daemon changed to ${daemon}`);
        const changed = await ic([`engine`, `daemon`, daemon, ...given, `--yes`], MOVE_MS);
        const runs = await ic([`engine`, `daemon`, `--json`], 60_000);
        if (changed.code !== 0 || !runs.stdout.includes(`"daemon":"${daemon}"`)) {
            harness.fail(`ic engine daemon ${daemon} exited ${changed.code}`, `${said(changed)}\n${said(runs)}`);
            return;
        }
        harness.pass(`the engine runs ${daemon}`);
        const carried = await docker([`exec`, container, `cat`, MARKER]);
        if (carried.code === 0 && carried.stdout.trim() === stamp) {
            harness.pass(`the sandbox and its file are on ${daemon}`);
        } else {
            harness.fail(`the sandbox on ${daemon} does not hold the file written before`, said(carried));
        }
        assertOriginalKey(harness, keyBefore, await docker(keyCommand), `on ${daemon}`);
        const port = (await docker([`port`, container])).stdout.match(/127\.0\.0\.1:(\d+)/)?.[1];
        await harness.untilTrue(
            120,
            `Windows reaches the sandbox's daemon on ${daemon} (127.0.0.1:${port ?? `no port`})`,
            async () => port !== undefined && (await httpStatus(`http://127.0.0.1:${port}/health`)) === 200,
        );
    }
};

const moveBothWays = async (harness: Harness, context: MoveContext): Promise<void> => {
    const { ic, status, docker, options } = context;
    const fixture = await createMoveFixture(harness, context);
    if (fixture === undefined) {
        return;
    }
    const { container, stamp, keyCommand, keyBefore } = fixture;

    harness.section(`moved onto Intentic's engine`);
    const there = await ic([`engine`, `move`, `--to`, `intentic`, `--yes`], MOVE_MS);
    const steps = moveLines(there.stdout).map((line) => String(line[`step`]));
    if (there.code === 0 && steps.includes(`done`)) {
        harness.pass(`ic engine move --to intentic finished (${steps.filter((step) => step === `moved`).length} moved)`);
    } else {
        harness.fail(`ic engine move --to intentic exited ${there.code}`, said(there));
        return;
    }
    const onOurs = await status();
    if (onOurs?.engine === `intentic` && onOurs.active) {
        harness.pass(`this PC now runs its sandboxes on Intentic's engine`);
    } else {
        harness.fail(`the move did not switch the PC`, JSON.stringify(onOurs));
    }
    const carried = await docker([`exec`, container, `cat`, MARKER]);
    if (carried.code === 0 && carried.stdout.trim() === stamp) {
        harness.pass(`the file written on Docker Desktop is in the sandbox on Intentic's engine`);
    } else {
        harness.fail(`the sandbox on Intentic's engine does not hold the file written before the move`, said(carried));
    }
    assertOriginalKey(harness, keyBefore, await docker(keyCommand), `on Intentic's engine`);
    const port = (await docker([`port`, container])).stdout.match(/127\.0\.0\.1:(\d+)/)?.[1];
    if (port === undefined) {
        harness.fail(`the moved sandbox publishes no loopback port`);
    } else {
        await harness.untilTrue(
            120,
            `Windows reaches the moved sandbox's daemon at 127.0.0.1:${port}`,
            async () => (await httpStatus(`http://127.0.0.1:${port}/health`)) === 200,
        );
    }

    if (options.engined !== undefined) {
        await daemonBothWays(harness, context, fixture, options.engined);
    }

    harness.section(`moved back to Docker Desktop`);
    const back = await ic([`engine`, `move`, `--to`, `docker-desktop`, `--yes`], MOVE_MS);
    if (back.code === 0) {
        harness.pass(`ic engine move --to docker-desktop finished`);
    } else {
        harness.fail(`ic engine move --to docker-desktop exited ${back.code}`, said(back));
        return;
    }
    const home = await run(`docker`, [`exec`, container, `cat`, MARKER]);
    if (home.code === 0 && home.stdout.trim() === stamp) {
        harness.pass(`the file came back to Docker Desktop with the sandbox`);
    } else {
        harness.fail(`the sandbox back on Docker Desktop does not hold the file`, said(home));
    }
    assertOriginalKey(harness, keyBefore, await run(`docker`, keyCommand), `back on Docker Desktop`);
    const cleaned = await ic([`engine`, `cleanup`, `--now`], 5 * 60_000);
    if (cleaned.code === 0) {
        harness.pass(`the copies the moves left behind are removed`);
    } else {
        harness.fail(`ic engine cleanup --now exited ${cleaned.code}`, said(cleaned));
    }
};
