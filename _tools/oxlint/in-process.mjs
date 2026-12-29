// OXLINT RUN IN THIS PROCESS, for the per-edit hook (lint-edit.mjs). Its command is a node that loads the native binding,
// 1.1 MB of its own JS and the plugin's TypeScript before it reads a file, and an edit runs it once per fix pass and once
// more for the file as HEAD holds it. Here all of that loads once, into the node the hook already is, so an edit starts no
// second one and each further pass costs the linting alone. What runs is what the command runs: its own `lint` with its
// own arguments, answering with the same report. Measured on one daemon `.ts` file (2026-12-29, 24 cores): 0.51 s of CPU
// an edit through the command, 0.30 s here, and 0.12 s for each further pass.
//
// `lint` prints from native code, straight to file descriptor 1, which nothing in JS can listen to. So descriptor 1 is
// pointed at a scratch file first, for the rest of the process: the hook itself says everything on stderr.
//
// These are the package's own modules, not its public interface. Where they do not load, or hold something else after an
// upgrade, there is no report from here and the caller runs the command (added.mjs).
import { closeSync, existsSync, fstatSync, ftruncateSync, mkdtempSync, openSync, readSync, rmSync } from "node:fs";
import * as nodeModule from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The environment every oxlint run takes. Its allocator (mimalloc) asks the kernel to back a 1 GiB arena with huge pages,
 * and on a machine short of memory each first touch then stops to compact memory until 2 MB lie side by side: the same
 * run on the same file took from 80 ms to 1.7 s of system time (2026-12-29, 8 GB free of 44). Small pages cost it nothing.
 */
export const OXLINT_ENV = { MIMALLOC_ALLOW_THP: `0` };

const STDOUT = 1;

// Descriptor 1 moved to a file only this process holds: the lowest free descriptor is the one an open takes. Opened with
// `a+` (O_APPEND) so native writes always start at the current end even after `ftruncateSync(1, 0)` clears the previous
// call's output in a long-lived worker process. Undefined when it did not, with the answer then going nowhere anyone reads.
const captureStdout = () => {
    const folder = mkdtempSync(join(tmpdir(), `oxlint-report-`));
    try {
        closeSync(STDOUT);
        return openSync(join(folder, `report.json`), `a+`) === STDOUT;
    } finally {
        // The open descriptor keeps the file; its name is not needed again.
        rmSync(folder, { recursive: true, force: true });
    }
};

// What was printed since the start of this call, with the scratch file truncated right after so a long-lived worker never
// accumulates past reports on disk.
const drainPrinted = () => {
    const size = fstatSync(STDOUT).size;
    const bytes = Buffer.alloc(size);
    readSync(STDOUT, bytes, 0, bytes.length, 0);
    ftruncateSync(STDOUT, 0);
    return bytes.toString(`utf8`);
};

// A plugin's TypeScript read as an ES module at once. No package.json says it is one, so node first tries it as CommonJS,
// warns on stderr, which here is the hook's own report, and reads it again.
const readPluginsAsModules = (checkout) => {
    const plugins = pathToFileURL(join(checkout, `_tools/oxlint/`)).href;
    nodeModule.registerHooks?.({
        load: (url, context, next) => next(url, url.startsWith(plugins) && url.endsWith(`.ts`) ? { ...context, format: `module-typescript` } : context),
    });
};

// The package's `lint` as a function of its arguments, or undefined when this install does not have it.
const load = async (oxlint, checkout) => {
    const dist = join(dirname(oxlint), `../oxlint/dist`);
    // On Windows native code prints to a handle the descriptor does not move.
    if (process.platform === `win32` || !existsSync(dist)) {
        return undefined;
    }
    Object.assign(process.env, OXLINT_ENV);
    const module = (name) => import(pathToFileURL(join(dist, name)).href);
    // Exported under a minified name, so it is found by its own.
    const lint = Object.values(await module(`bindings.js`)).find((each) => each?.name === `lint`);
    const { loadPlugin, setupRuleConfigs, lintFile } = await module(`plugins.js`);
    if ([lint, loadPlugin, setupRuleConfigs, lintFile].includes(undefined)) {
        return undefined;
    }
    readPluginsAsModules(checkout);
    // A plugin registers its rules once in a process and refuses a second time, so a later run is told what the first was.
    const plugins = new Map();
    const loadOnce = (path, ...named) => {
        if (!plugins.has(path)) {
            plugins.set(path, loadPlugin(path, ...named));
        }
        return plugins.get(path);
    };
    // The last three serve an editor's workspaces and JS config files, neither of which a run over one `.json` config has.
    const none = async () => undefined;
    return captureStdout() ? (args) => lint(args, loadOnce, setupRuleConfigs, lintFile, none, () => undefined, none) : undefined;
};

let loading;

/** What oxlint prints for `args`, run from `checkout` in this process; undefined when it cannot run here. */
export const lintHere = async (oxlint, checkout, args) => {
    try {
        loading ??= load(oxlint, checkout);
        const lint = await loading;
        if (lint === undefined) {
            return undefined;
        }
        ftruncateSync(STDOUT, 0);
        process.chdir(checkout);
        await lint(args);
        return drainPrinted();
    } catch {
        // whatever kept it from running here, the command is asked instead and says so itself
        return undefined;
    }
};
