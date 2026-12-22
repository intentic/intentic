import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_IDENTIFIER } from "./constants.js";

export interface HermeticDesktop {
    readonly appUrl: string;
    readonly workspaceInspectable: boolean;
    readonly workspaceRequested: () => boolean;
    readonly setupStarted: () => boolean;
    /** Forgets a setup already run, so the next link's run is its own to show. */
    readonly forgetSetup: () => Promise<void>;
    readonly close: () => Promise<void>;
}

/** Binds `server` to a free loopback port and answers it: the stand-ins this tier and the outage tier serve. */
export const listen = async (server: Server): Promise<number> =>
    await new Promise<number>((resolve, reject) => {
        server.once(`error`, reject);
        server.listen(0, `127.0.0.1`, () => {
            server.off(`error`, reject);
            const address = server.address();
            if (address === null || typeof address === `string`) {
                reject(new Error(`the local desktop stub did not bind a TCP port`));
                return;
            }
            resolve(address.port);
        });
    });

/** Puts one environment variable back as it was, absent included. */
export const restore = (key: string, value: string | undefined): void => {
    if (value === undefined) {
        delete process.env[key];
        return;
    }
    process.env[key] = value;
};

/* THE FILES THE APP DECIDES A BARE LAUNCH BY, pinned for the run and put back after it (2026-10-12). The runner is a PC
 * that is also used, by its owner's own installs and by the nightly's deeper tiers, which connect real sandboxes, and an
 * uninstall left the app's config directory where it was: so whatever that directory last held decided which window
 * this tier's launch opened. An uninstall takes the directory now (installer-hooks.nsh, 2026-10-18), but one that never
 * ran (a run cut short, a runner that lost its job) or an older build's still leaves it. A PC that hosts sandboxes, launched while Docker Desktop is down (it does not start itself
 * at sign-in), opens This device for the engine rather than the workspace (lib.rs `opening`), and the launch's check of
 * the workspace page waited out its 30 seconds for a request that was never coming (run 38301566644, after the run
 * before it lost its runner mid-tier). `undefined` names a file that must not exist. */
/** A roster listing one sandbox and nobody signed in. Since 2026-12-08 a launch last used through the workspace opens it
 * only where the workspace last listed a sandbox (desktop-app state.rs `opening`), and otherwise This computer's Agents,
 * so without one the launch's check of the workspace page, and the setups a deep link hands that window, waited out
 * their time for a page that was never loaded (run 48151107086). */
export const ROSTER_WITH_A_SANDBOX = JSON.stringify({ sandboxes: [{ id: `smoke-sandbox`, name: `Smoke sandbox`, place: `cloud`, shared: false }] });

export const launchState = (workspaceUrl: string, platformUrl: string): ReadonlyMap<string, string | undefined> =>
    new Map([
        // Settings come before environment defaults in the app, so a developer setting kept across an uninstall would win.
        [`settings.json`, JSON.stringify({ appUrl: workspaceUrl, platformUrl }, undefined, 2)],
        // The face a bare launch opens (state.rs `Face`): the workspace, which is what the launch section checks.
        [`last-face.json`, JSON.stringify(`workspace`)],
        // A sandbox the workspace last listed, without which that face gives way to This computer's Agents.
        [`roster.json`, ROSTER_WITH_A_SANDBOX],
        // No sandbox hosted here, so the launch never waits on this PC's engine.
        [`hosts-sandboxes.json`, JSON.stringify(false)],
        // No setup an earlier run left parked, whichever release parked it: the launch would run it.
        [`handed-setup.json`, undefined],
        [`resume-setup.json`, undefined],
        // A test install, never a person's: every event the app sends says `internal: true` (launch.rs
        // `telemetry_internal`). The job's INTENTIC_TELEMETRY_INTERNAL says the same; the file also reaches a launch
        // the OS starts outside this process's environment.
        [`telemetry-internal`, `1\n`],
        // And sends nothing at all (2026-11-23): this tier tests the install, not analytics, so the app's own launch
        // reports and its setup's events (launch.rs `analytics_allowed`, the launcher's analytics.ts) stay home. The
        // stub `ic` below exits 1 on purpose, which the hosted analytics counted as a failed install
        // (`desktop_install_finished`, `ok: false`, `steps: 0`) on every release. The marker above still tags what the
        // workspace page in the window sends, which reads its own consent.
        [`analytics-consent`, `deny`],
    ]);

// Writes each file as `files` says (or removes it), and answers what puts every one back exactly as it was. The
// directory itself may be gone by then, taken by the uninstall the tier runs, and is made again for a file that was
// there before the run.
export const pinFiles = async (directory: string, files: ReadonlyMap<string, string | undefined>): Promise<() => Promise<void>> => {
    const put = async (name: string, content: string | Buffer | undefined): Promise<void> => {
        const path = join(directory, name);
        if (content === undefined) {
            await rm(path, { force: true });
            return;
        }
        await mkdir(directory, { recursive: true });
        await writeFile(path, content);
    };
    const before = new Map<string, Buffer | undefined>();
    for (const [name, content] of files) {
        const path = join(directory, name);
        before.set(name, existsSync(path) ? await readFile(path) : undefined);
        await put(name, content);
    }
    return async () => {
        for (const [name, content] of before) {
            await put(name, content);
        }
    };
};

/* The cold OS launch inherits this process's environment through PowerShell's Start-Process. */
export const prepareHermeticDesktop = async (configuredAppUrl: string | undefined): Promise<HermeticDesktop> => {
    let workspaceRequested = false;
    const server = createServer((request, response) => {
        if (request.method === `GET`) {
            workspaceRequested = true;
        }
        response.writeHead(200, { "content-type": `text/html; charset=utf-8`, "cache-control": `no-store`, connection: `close` });
        response.end(`<!doctype html><html><head><title>Intentic smoke workspace</title></head><body>ready</body></html>`);
    });
    const port = await listen(server);
    const origin = `http://127.0.0.1:${port}`;
    const workspaceUrl = configuredAppUrl ?? origin;
    const directory = await mkdtemp(join(tmpdir(), `intentic-desktop-smoke-`));
    const marker = join(directory, `setup-started`);
    const docker = join(directory, `docker.cmd`);
    const ic = join(directory, `ic.cmd`);
    await writeFile(docker, `@echo off\r\nexit /b 0\r\n`);
    await writeFile(ic, `@echo off\r\n> "${marker}" echo started\r\nexit /b 1\r\n`);

    // Written where the installed app reads them (its Tauri config directory), so the cold launch is this run's own
    // whatever the runner kept (launchState).
    const appData = process.env[`APPDATA`];
    if (appData === undefined || appData === ``) {
        throw new Error(`APPDATA is unavailable; the installed app's settings location cannot be prepared`);
    }
    const restoreState = await pinFiles(join(appData, APP_IDENTIFIER), launchState(workspaceUrl, origin));

    const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === `path`) ?? `Path`;
    const previous = {
        path: process.env[pathKey],
        appUrl: process.env[`INTENTIC_APP_URL`],
        platformUrl: process.env[`INTENTIC_PLATFORM_URL`],
        icBin: process.env[`IC_BIN`],
        disableUpdateCheck: process.env[`INTENTIC_DISABLE_UPDATE_CHECK`],
    };
    process.env[pathKey] = `${directory};${previous.path ?? ``}`;
    process.env[`INTENTIC_APP_URL`] = workspaceUrl;
    process.env[`INTENTIC_PLATFORM_URL`] = origin;
    process.env[`IC_BIN`] = ic;
    process.env[`INTENTIC_DISABLE_UPDATE_CHECK`] = `1`;

    return {
        appUrl: workspaceUrl,
        workspaceInspectable: configuredAppUrl === undefined,
        workspaceRequested: () => workspaceRequested,
        setupStarted: () => existsSync(marker),
        forgetSetup: () => rm(marker, { force: true }),
        close: async () => {
            restore(pathKey, previous.path);
            restore(`INTENTIC_APP_URL`, previous.appUrl);
            restore(`INTENTIC_PLATFORM_URL`, previous.platformUrl);
            restore(`IC_BIN`, previous.icBin);
            restore(`INTENTIC_DISABLE_UPDATE_CHECK`, previous.disableUpdateCheck);
            await restoreState();
            await new Promise<void>((resolve, reject) => {
                server.close((error) => (error === undefined ? resolve() : reject(error)));
            });
            await rm(directory, { recursive: true, force: true });
        },
    };
};
