import { type InstallScript, installScriptUrl, oneLinerCommand, oneLinerHostOf } from "@intentic/constants";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Device, DeviceCommand, DeviceCommandInput, DeviceCommandResult } from "@intentic/sandbox-contract/schemas/devices";
import type { DeviceFacts } from "@intentic/sandbox-contract/schemas/hosts";

import {
    DEV_REBUILD_ALIVE_MARK,
    DEV_REBUILD_CANCEL_MARK,
    DEV_REBUILD_EXIT_MARK,
    DEV_REBUILD_HOLD_MARK,
    DEV_REBUILD_QUIET_MARK,
    DEV_REBUILD_SWAP_MARK,
    DEV_REBUILD_TASKS_MARK,
    devRebuildHoldPath,
    devRebuildLogPath,
    devRebuildPidPath,
    pathReach,
} from "@intentic/sandbox-contract/schemas/devices";
import { HOST_NATIVE_ENVIRONMENT, hostConnectionKey, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import { powershellQuote, shellQuote } from "@intentic/sandbox-run/quote";
import { ORPCError } from "@orpc/server";
import type { Services } from "../composition.js";
import type { SyncMode } from "../peers/enrollment.js";
import { callTool, heldHostDevicesFrom, stalePull } from "./device-reports.js";
import { pairedByProblem } from "./enrollment/paired-by.js";
import { hostSummaries, readHostFiles } from "./host-peer.js";
import { ownSlug } from "./self-host.js";

// This product's own CLI, run from a button on a device the user connected. The set of actions is closed and the
// command line is built here: what reaches the argv is a NAME from the contract's enum, a pattern-bounded sandbox id
// or folder, and values only the daemon holds (the dev checkout this container records, a pairing minted for the one
// call). Not a general remote-execution surface; the machine still refuses via its own switch.

// This side's timeout exceeds the machine's own budget, so an overrun surfaces as its answer, not a cutoff.
const COMMAND_TIMEOUT_MS = 20_000;
// A build (dev-restart) or an install that fetches Mutagen and cloudflared (sync-install) is minutes, not seconds; the
// machine's own ceiling is ten minutes, and the hub's connection ceiling is above that.
const LONG_COMMAND_TIMEOUT_MS = 8 * 60_000;
// READING THE REBUILD LOG IS A `stat` AND A `tail` AND STILL NEEDS THIS. What costs is getting there — a login shell,
// and on a PC a `wsl.exe` session on top of it — on the one machine guaranteed to be flat out, because the build being
// read about is what is loading it. Unlike the launch beside it, this is the command whose answer nobody waits on: it
// is polled every few seconds for the length of a build, so its budget buys a truthful reading rather than a wait.
// Measured on a rebuild at load 19.5, the 20s default was killed mid-poll while the build carried on to exit 0.
const UNDER_LOAD_TIMEOUT_MS = 60_000;
// Slack over the machine's own budget, whichever budget the command chose.
const CALL_SLACK_MS = 5_000;

// What the daemon knows when it fills in a command line. Only `sandboxId` and `localDir` come from the caller, both
// pattern-bounded by the contract; the rest is this sandbox's own knowledge of itself and of the machine it is talking
// to, which is the whole reason these lines are built here rather than sent by a browser.
export interface DeviceCommandFacts {
    // The card the caller's connection is of and the environment it is, off its enrollment's record: what a route to
    // a sibling environment of the same computer is built from.
    readonly card: string;
    readonly environment: string;
    readonly sandboxId: string | undefined;
    readonly ownSlug: string | undefined;
    readonly devRoot: string | undefined;
    readonly publicUrl: string;
    readonly platform: string | undefined;
    // That door's connect-time self-description, which is what says whether a Windows PC has a distro to cross into
    // and whether its agent is new enough to be asked (`wslDistros`). Absent for a card that has never connected.
    readonly hostFacts: DeviceFacts | undefined;
    readonly mode: "sync" | "mirror" | undefined;
    readonly localDir: string | undefined;
    // File sync moves here from the computer that has it now.
    readonly takeover?: boolean | undefined;
    /** The two per-port mirror switches only; already bounded to 1-65535 by the contract. */
    readonly port: number | undefined;
    // The folder of the pairing a sync switch acts on, from readings already held. Which environment of that computer
    // runs mutagen for it is decided by where that folder is, so this is what routes the switch.
    readonly pairedDir: string | undefined;
    // This machine's connections holding a socket right now, by environment key. An environment with its own agent is
    // talked to directly; one without is reached by crossing from the door that is open.
    readonly connections: readonly string[];
    /** Minted for this one call, and only for a command whose spec asks for one. */
    readonly pairToken: string | undefined;
    // The single-use short code minted beside it, standing for the token, the mode and the folder: what the line
    // carries instead of them (`sync/<host>/<code>`).
    readonly pairCode: string | undefined;
}

// Where this command will run, once the route is known: the environment it lands in decides the dialect a line is
// written in, which is why the route is computed before the line rather than after.
export interface DeviceCommandRoute {
    /** The environment the line runs in (`native`, `wsl:<distro>`); absent for a command that names no path. */
    readonly environment?: string;
    // That environment's OWN connection of this machine, when it holds a socket: one hop fewer than crossing, its own
    // login shell, and no `wsl.exe` session to be torn down under a detached build.
    readonly connection?: string;
    /** `run_command`'s crossing, for an environment of that computer with no agent of its own. */
    readonly in?: string;
    /** Why nothing of that computer can run it; the line is never built when this is set. */
    readonly refusal?: string;
}

interface DeviceCommandSpec {
    /** What the action did, in this side's words, for the case where the CLI itself printed nothing. */
    readonly done: string;
    // The command line, or undefined when this sandbox cannot form one; `needs` then says what is missing, since
    // "no line" is a fact about where this sandbox runs rather than a failure on the device.
    // Takes the route because a crossed command lands in another shell: `sync-install` writes PowerShell for the
    // Windows side and sh for a distro, and which of those it is follows the folder, not the door. An absent route
    // means the line runs in the door's own shell, which is every command that names no path.
    readonly line: (facts: DeviceCommandFacts, route?: DeviceCommandRoute) => string | undefined;
    /** Why a command could not be formed here, in the refusal's own words. */
    readonly needs?: string;
    // What the CALLER has to name for this command to mean anything, refused before a line is built. Checked here
    // rather than in the schema, since both fields are optional for the commands that don't take them: the
    // destructive action refuses to run fleet-wide, and a port switch has nothing to act on without its number.
    readonly requires?: readonly ("sandboxId" | "port")[];
    /** Above the 20s default for a command that downloads, builds, or has to reach a machine busy doing one. */
    readonly timeoutMs?: number;
    /** Mints a single-use desktop-sync pairing for this call; only the enrolling command asks. */
    readonly mints?: boolean;
    /** Only reads, so the machine's held reading still stands after it (every other command makes it due again). */
    readonly readsOnly?: boolean;
    // The path on the device this line is written for, when it has one. Only the environment holding that path can
    // run the line, and a PC answers for its containers through every door on it, so the door that reports this
    // sandbox is not yet the door that can `cd` into its checkout.
    readonly path?: (facts: DeviceCommandFacts) => string | undefined;
}

// With an id, acts on one paired sandbox; bare, acts on every sandbox the device pairs. Only the reversible verbs offer
// the bare form; sync-unpair and the port switches are refused without an id.
const forSandbox = (base: string, sandboxId: string | undefined): string => (sandboxId === undefined ? base : `${base} --sandbox ${sandboxId}`);

// The same for the port the two per-port switches act on. Absent is unreachable — `requires` turns the call away
// before any line is built — so this never has to invent a number for a command that has to name one.
const forPort = (base: string, port: number | undefined): string => (port === undefined ? base : `${base} --port ${port}`);

// A folder as one word of the shell the line runs in, quoted by that shell's one quoter. A leading `~` is expanded by a
// shell only outside quotes, so the daemon writes the home variable itself, outside the quoted rest: the contract's own
// schema refuses a `$` from the caller, which makes it the only one in the line.
const HOME_PREFIX = /^~(?=[\\/]|$)/;

const shellDir = (dir: string): string => {
    const rest = dir.replace(HOME_PREFIX, "");
    if (rest === dir) {
        return shellQuote(dir);
    }
    return rest === "" ? `"$HOME"` : `"$HOME"${shellQuote(rest)}`;
};

const powershellDir = (dir: string): string => {
    const rest = dir.replace(HOME_PREFIX, "");
    if (rest === dir) {
        return powershellQuote(dir);
    }
    return rest === "" ? "$HOME" : `($HOME + ${powershellQuote(rest)})`;
};

// BOTH DEV COMMANDS NEED pnpm, AND THE AGENT'S SHELL USUALLY HASN'T GOT IT. Its installer writes PNPM_HOME into the
// INTERACTIVE rc (.zshrc/.bashrc); the agent runs a login shell, which never reads those, so a line that just says
// `pnpm` dies with "command not found" on a machine where the owner's own terminal runs it fine. Prepended rather than
// substituted: a PATH that already has pnpm keeps winning, and a machine that keeps it elsewhere is unaffected.
const WITH_PNPM = 'export PNPM_HOME="${PNPM_HOME:-$HOME/.local/share/pnpm}"; export PATH="$PNPM_HOME:$PNPM_HOME/bin:$PATH";';

// WHAT MAKES A DETACHED BUILD OUTLIVE A CROSSED CALL. `in: "wsl:<distro>"` runs as `wsl.exe --exec sh -lc <script>`,
// and WSL tears that session down as it exits. Measured on a real one: `nohup` alone does not save a pnpm/node tree —
// it died the instant the build phase ended, leaving no exit mark and a card that span forever — and a session of its
// own does. Resolved rather than spelled, so a machine without `setsid` (macOS) expands it to nothing and keeps the
// shape that has always worked there.
const OWN_SESSION = "detach=$(command -v setsid 2>/dev/null || true);";

// An agent's install one-liner in its target's own dialect, `device/<host>/<code>` or `sync/<host>/<code>` from the
// shared table (@intentic/constants), so this side and the editor spell the URL one way. Undefined for a sandbox no
// one-liner can reach (localhost, in local dev) or no code; the caller then falls back to `agentInstallLine`.
// An install line as a device RUNS it, judged by its exit code. Under `powershell -Command`, a script piped into iex
// reports through $LASTEXITCODE and never exits (that would close a person's window), so the process ends 0 whatever
// happened; this tail hands the script's code on, and a failed download (no code set, last pipeline failed) as 1.
export const exitingLine = (dialect: "powershell" | "sh", line: string): string =>
    dialect === "powershell" ? `${line}; $ok = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $ok) { exit 1 }` : line;

export const codedInstallLine = (dialect: "powershell" | "sh", verb: "device" | "sync", publicUrl: string, code: string | undefined): string | undefined => {
    const host = oneLinerHostOf(publicUrl);
    return host === undefined || code === undefined ? undefined : oneLinerCommand(verb, [host, code], dialect === "powershell" ? "ps1" : "sh");
};

// The older form, for a sandbox reached on localhost: the values as environment, every one already quoted for that shell.
export const agentInstallLine = (
    dialect: "powershell" | "sh",
    scripts: { readonly powershell: InstallScript; readonly sh: InstallScript },
    env: Readonly<Record<string, string>>,
): string =>
    dialect === "powershell"
        ? `${Object.entries(env)
              .map(([name, value]) => `$env:${name}=${value};`)
              .join(" ")} irm ${installScriptUrl(scripts.powershell)} | iex`
        : `curl -fsSL ${installScriptUrl(scripts.sh)} | env ${Object.entries(env)
              .map(([name, value]) => `${name}=${value}`)
              .join(" ")} sh`;

// The install one-liner for this sandbox, in the dialect of the environment it will RUN in — the same `sync/<host>/<code>`
// the card's copyable command is, built from the same table (@intentic/constants); the folder and mode ride the code.
// The folder is what picks that environment (`doorRoute`), so a folder in a distro gets the sh form inside that distro
// even when the door is the PC's Windows side.
const installLine = (facts: DeviceCommandFacts, route: DeviceCommandRoute = {}): string | undefined => {
    if (facts.pairToken === undefined || facts.publicUrl === "") {
        return undefined;
    }
    // Mirror enrollments carry no folder at all: they forward ports and touch no files.
    const dir = facts.mode === "mirror" ? undefined : facts.localDir;
    const windowsTarget = route.environment === undefined ? facts.platform === "windows" : route.environment === HOST_NATIVE_ENVIRONMENT;
    const dialect = windowsTarget ? "powershell" : "sh";
    const quote = dialect === "powershell" ? powershellQuote : shellQuote;
    const pairing = { SANDBOX_URL: quote(facts.publicUrl), PAIR_TOKEN: quote(facts.pairToken) };
    const folder = dir === undefined ? {} : { SYNC_DIR: dialect === "powershell" ? powershellDir(dir) : shellDir(dir) };
    const env = { ...pairing, ...folder, ...(facts.takeover === true && facts.mode !== "mirror" ? { TAKEOVER: quote("1") } : {}) };
    const line =
        codedInstallLine(dialect, "sync", facts.publicUrl, facts.pairCode) ??
        agentInstallLine(dialect, { powershell: "desktopPs1", sh: "desktopSh" }, env);
    return exitingLine(dialect, line);
};

// EVERY SWITCH OVER AN EXISTING PAIRING GOES WHERE ITS FOLDER IS. One agent per OS install holds the mutagen session
// it started, so `intentic-machine sync …` only reaches it in that environment — and the folder the pairing reports is
// what says which. A ports-only enrollment has no folder and stays on the side the card is named after, which is
// where its forwarder runs.
const pairedFolder = (facts: DeviceCommandFacts): string | undefined => facts.pairedDir;

// TURBO'S OWN COUNT, read off the whole log by `dev-rebuild-log`: one line per task as it starts (`@pkg:build: cache hit,
// replaying logs …`, `cache miss, executing …`), and its summary at the end (` Tasks:    48 successful, 48 total`).
// Single-quoted in the line, so neither may hold a quote; ERE, for grep -E and sed -E alike.
const TURBO_TASK_STARTED = ":build: cache (hit|miss|bypass)";
const TURBO_TASKS_SUMMARY = "Tasks: +[0-9]+ successful, +[0-9]+ total";

// Room for the ten seconds a cancelled build is given to stop, and the reach to a machine the build is loading.
const CANCEL_TIMEOUT_MS = 40_000;

// The cancel, as the machine runs it. `pkill -s` stops a session (Linux, BSD); `kill -- -sid` the same session's group
// where pkill is missing; and on a machine with no setsid (macOS), where the build never got a session of its own, its
// direct children and itself. Whatever is left after ten seconds is killed.
// ONE REBUILD PER SANDBOX. A second one started while the first still runs (a hung `docker buildx` never ends by itself)
// overwrites the first's pid file, which leaves the first beyond any cancel: on rog, 2026-10-26, four such builds had
// sat in `docker buildx build` for one to five days each. So a rebuild whose session still runs refuses the next, in
// words, and the cancel is what clears the way. The pid file alone is not trusted: a session gone since (a slept
// machine never removes it) may have handed its number to something else, so only a process that IS a rebuild counts.
// The test itself is shared with `dev-rebuild-log`, which prints its answer for the card: whatever this guard would
// refuse over, the card is following, with its cancel and its restart levers, never a bare refusal with nothing to act on.
const rebuildAlive = (slug: string): string =>
    `sid=$(cat ${shellDir(devRebuildPidPath(slug))} 2>/dev/null || true); case "$sid" in ''|*[!0-9]*) sid='' ;; esac; ` +
    `alive=0; if [ -n "$sid" ] && ps -o args= -p "$sid" 2>/dev/null | grep -q 'rebuild:sandbox'; then alive=1; fi;`;

const rebuildRunningGuard = (slug: string): string =>
    `${rebuildAlive(slug)} if [ "$alive" = 1 ]; then ` +
    `echo "A rebuild of this sandbox is already running on that device. Let it finish, or cancel it before starting another." >&2; exit 3; fi;`;

const cancelLine = (slug: string): string =>
    [
        `log=${shellDir(devRebuildLogPath(slug))}; pidf=${shellDir(devRebuildPidPath(slug))}; hold=${shellDir(devRebuildHoldPath(slug))};`,
        `if [ -f "$log" ] && grep -q '^${DEV_REBUILD_SWAP_MARK}' "$log"; then echo "The rebuild is already restarting the sandbox onto its new image, and that can't be stopped halfway. It reconnects on its own when it is done." >&2; exit 3; fi;`,
        `sid=$(cat "$pidf" 2>/dev/null || true); case "$sid" in ''|*[!0-9]*) sid='' ;; esac;`,
        `if [ -n "$sid" ] && kill -0 "$sid" 2>/dev/null; then`,
        `pkill -TERM -s "$sid" 2>/dev/null || kill -TERM -- "-$sid" 2>/dev/null || { pkill -TERM -P "$sid" 2>/dev/null; kill -TERM "$sid" 2>/dev/null; };`,
        `n=0; while kill -0 "$sid" 2>/dev/null && [ "$n" -lt 10 ]; do sleep 1; n=$((n + 1)); done;`,
        `pkill -KILL -s "$sid" 2>/dev/null || kill -KILL -- "-$sid" 2>/dev/null || kill -KILL "$sid" 2>/dev/null;`,
        `printf '\\n${DEV_REBUILD_CANCEL_MARK}\\n${DEV_REBUILD_EXIT_MARK} 130\\n' >> "$log"; rm -f "$pidf" "$hold";`,
        `echo "Cancelled. The sandbox keeps running the image it had.";`,
        `elif [ -f "$log" ] && grep -q '^${DEV_REBUILD_EXIT_MARK}' "$log"; then rm -f "$pidf" "$hold"; echo "That rebuild had already ended.";`,
        `elif [ -n "$sid" ]; then printf '\\n${DEV_REBUILD_CANCEL_MARK}\\n${DEV_REBUILD_EXIT_MARK} 130\\n' >> "$log"; rm -f "$pidf" "$hold"; echo "That rebuild was no longer running; it is marked as cancelled.";`,
        `else echo "This rebuild left no record of its process, so it can't be stopped from here. Stop it on that device, or let it finish." >&2; exit 3; fi`,
    ].join(" ");

export const DEVICE_COMMANDS: Readonly<Record<DeviceCommand, DeviceCommandSpec>> = {
    "mirror-off": {
        done: "Port mirroring is off on that device. File syncing is untouched.",
        line: ({ sandboxId }) => forSandbox("intentic-machine sync mirror off", sandboxId),
        path: pairedFolder,
    },
    "mirror-on": {
        done: "Port mirroring is back on. Ports return to that device's localhost within a few seconds.",
        line: ({ sandboxId }) => forSandbox("intentic-machine sync mirror on", sandboxId),
        path: pairedFolder,
    },
    // The per-port pair, and the reason it exists: a number permanently taken on that machine's localhost is not a
    // contest that resolves, and turning every port off to be rid of one standing notice is the wrong trade. Both
    // name one sandbox and one port, which is why they are the only commands here refused without both.
    "mirror-ignore": {
        done: "That port stays off this device's localhost. Every other port this sandbox serves keeps being mirrored.",
        line: ({ sandboxId, port }) => forPort(forSandbox("intentic-machine sync mirror ignore", sandboxId), port),
        path: pairedFolder,
        requires: ["sandboxId", "port"],
    },
    "mirror-unignore": {
        done: "That port is being mirrored again. It returns to that device's localhost within a few seconds.",
        line: ({ sandboxId, port }) => forPort(forSandbox("intentic-machine sync mirror unignore", sandboxId), port),
        path: pairedFolder,
        requires: ["sandboxId", "port"],
    },
    // Pausing sync holds back the copy of the sandbox's own state too, so nothing writes into a folder mid-pause.
    "sync-pause": {
        done: "File syncing is paused on that device. Its ports keep being mirrored.",
        line: ({ sandboxId }) => forSandbox("intentic-machine sync pause", sandboxId),
        path: pairedFolder,
    },
    "sync-resume": {
        done: "File syncing has resumed on that device.",
        line: ({ sandboxId }) => forSandbox("intentic-machine sync resume", sandboxId),
        path: pairedFolder,
    },
    // Removes ONLY what the session already ignores — build output sitting inside directories this sandbox deleted,
    // which is what stops those deletions from ever reaching the device. Safe enough to be a button precisely because
    // it can destroy nothing sync would have carried; a conflict with two real copies is left for `Fix with agent`.
    "sync-clean": {
        done: "Cleared the build output that was holding this sandbox's deletions back. Syncing resumes on its own within a few seconds.",
        line: ({ sandboxId }) => forSandbox("intentic-machine sync clean", sandboxId),
        path: pairedFolder,
    },
    // Uninstall ends both sync sessions and self-revokes enrollment; the sandbox and local folder are untouched.
    "sync-unpair": {
        done: "That device has stopped syncing this sandbox. Its local folder is left exactly as it is.",
        line: ({ sandboxId }) => forSandbox("intentic-machine sync uninstall", sandboxId),
        path: pairedFolder,
        requires: ["sandboxId"],
    },
    // Enrolls the device we are already talking to, instead of printing its one-liner for someone to paste there. The
    // token is minted for this call alone and never leaves the daemon.
    "sync-install": {
        done: "That device is enrolled. Its folder and this sandbox's ports appear on its row within a few seconds.",
        line: installLine,
        needs: "this sandbox has no public address for a device to dial yet",
        timeoutMs: LONG_COMMAND_TIMEOUT_MS,
        mints: true,
        // WHICH SIDE SYNCS IS THE FOLDER'S ANSWER, not a second thing to choose: mutagen has to watch the filesystem
        // that holds it, so a `C:\…` folder enrolls the Windows side and a `/home/…` folder the distro, whichever
        // door the browser happened to name. A ports-only enrollment has no folder and stays where it was sent.
        path: (facts) => (facts.mode === "mirror" ? undefined : facts.localDir),
    },
    /* Dev rebuilds run detached and record an exit mark for later polling. */
    "dev-rebuild": {
        done: "The rebuild is running on that device. Your sandbox restarts on the new image when it is built, and this page reconnects on its own.",
        // ENDS WITH A SECOND OF FOREGROUND, WHICH IS LOAD-BEARING. A crossed call (`in: "wsl:<distro>"`) is
        // `wsl.exe --exec sh -lc <script>`, and WSL kills the session's processes the moment that exits — with
        // nothing else in the foreground, the exit races the background job and wins, leaving no build and not even
        // a log file. A started child survives; this is what gets it started.
        // `$detach` is the other half of the same lesson, measured the same way: `nohup` saves a lone `sh` but not a
        // pnpm/node tree, which was killed as the build phase ended — 77 KB of build output and no exit mark, so the
        // card span for as long as anyone watched it. A session of its own is what survives.
        // THE TWO FILES BESIDE THE LOG, handed to the build as variables rather than spelled inside its single quotes. The
        // hold file is the swap gate ic waits at (INTENTIC_SWAP_GATE, recreate.blood): one a previous run left behind is
        // cleared first, so a rebuild holds only when it is asked to now. The pid file is the build's session, written
        // by its own shell as it starts, which is what `dev-rebuild-cancel` stops.
        line: (facts) =>
            facts.devRoot === undefined || facts.ownSlug === undefined
                ? undefined
                : `${WITH_PNPM} ${OWN_SESSION} ${rebuildRunningGuard(facts.ownSlug)} mkdir -p "$HOME/.intentic/logs" && rm -f ${shellDir(devRebuildHoldPath(facts.ownSlug))} && cd ${shellDir(facts.devRoot)} && ` +
                  `INTENTIC_SWAP_GATE=${shellDir(devRebuildHoldPath(facts.ownSlug))} INTENTIC_REBUILD_PID=${shellDir(devRebuildPidPath(facts.ownSlug))} ` +
                  `$detach nohup sh -c 'echo $$ > "$INTENTIC_REBUILD_PID"; pnpm rebuild:sandbox ${facts.ownSlug}; printf "\\n${DEV_REBUILD_EXIT_MARK} %s\\n" "$?"; rm -f "$INTENTIC_REBUILD_PID"' > ${shellDir(devRebuildLogPath(facts.ownSlug))} 2>&1 & sleep 1`,
        needs: "only a dev sandbox launched by dev-sandbox.sh knows which checkout to rebuild from",
        path: (facts) => facts.devRoot,
    },
    /* The read side of the command above, polled by whoever is watching. Bounded twice (bytes, then lines) because it
     * is polled every few seconds and a docker build's log is not small; the header is the log's own mtime, which is
     * what separates a build sitting inside a slow layer from one whose machine went to sleep. Needs only the slug —
     * reading a log takes the log's name, not the checkout it came from — so a sandbox can still be told how its last
     * rebuild ended after the checkout it was built from has moved. */
    "dev-rebuild-log": {
        done: "That device has no rebuild log for this sandbox.",
        line: (facts) =>
            facts.ownSlug === undefined
                ? undefined
                : `${rebuildAlive(facts.ownSlug)} echo "${DEV_REBUILD_ALIVE_MARK} $alive"; ` +
                  `log=${shellDir(devRebuildLogPath(facts.ownSlug))}; if [ -f "$log" ]; then at=$(stat -c %Y "$log" 2>/dev/null || stat -f %m "$log" 2>/dev/null || echo); if [ -n "$at" ]; then echo "${DEV_REBUILD_QUIET_MARK} $(( $(date +%s) - at ))"; else echo "${DEV_REBUILD_QUIET_MARK} ?"; fi; ` +
                  `if [ -f ${shellDir(devRebuildHoldPath(facts.ownSlug))} ]; then echo "${DEV_REBUILD_HOLD_MARK} 1"; else echo "${DEV_REBUILD_HOLD_MARK} 0"; fi; ` +
                  `started=$(grep -cE '${TURBO_TASK_STARTED}' "$log" 2>/dev/null); total=$(grep -E '${TURBO_TASKS_SUMMARY}' "$log" 2>/dev/null | tail -n 1 | sed -E 's/.*, +([0-9]+) total.*/\\1/'); echo "${DEV_REBUILD_TASKS_MARK} \${started:-0} \${total:--}"; ` +
                  `tail -c 12000 "$log" | tail -n 80; else echo "${DEV_REBUILD_QUIET_MARK} -"; fi`,
        needs: "this sandbox does not know its own name, so it cannot name the log to read",
        timeoutMs: UNDER_LOAD_TIMEOUT_MS,
        // Polled every 4 s while a rebuild runs, and it changes nothing a reading shows.
        readsOnly: true,
        // The log, not the checkout: this is the one dev command that needs no checkout, and the log lives in the home
        // of whichever environment ran the build.
        path: (facts) => (facts.ownSlug === undefined ? undefined : devRebuildLogPath(facts.ownSlug)),
    },
    // THE REBUILD'S THREE LEVERS, each a file beside its log, so whoever asks (the card, or this sandbox once no agent is
    // mid-turn: dev-swap-when-idle.ts) needs nothing of the build but its slug. Holding before the gate is reached is
    // how a rebuild is told to wait; releasing a gate that is holding is the restart.
    "dev-rebuild-hold": {
        done: "The restart is held: the rebuild stops when its image is built, and waits for you before it touches the sandbox.",
        line: (facts) =>
            facts.ownSlug === undefined ? undefined : `mkdir -p "$HOME/.intentic/logs" && touch ${shellDir(devRebuildHoldPath(facts.ownSlug))}`,
        needs: "this sandbox does not know its own name, so it cannot name the rebuild to hold",
        path: (facts) => (facts.ownSlug === undefined ? undefined : devRebuildLogPath(facts.ownSlug)),
    },
    "dev-rebuild-release": {
        done: "The restart is let through: the sandbox restarts onto the new image as soon as it is built.",
        line: (facts) => (facts.ownSlug === undefined ? undefined : `rm -f ${shellDir(devRebuildHoldPath(facts.ownSlug))}`),
        needs: "this sandbox does not know its own name, so it cannot name the rebuild to let through",
        path: (facts) => (facts.ownSlug === undefined ? undefined : devRebuildLogPath(facts.ownSlug)),
    },
    // STOPS THE BUILD'S WHOLE SESSION (pnpm, turbo, docker's client, ic), never a container: past the gate's swap mark
    // the container is being replaced, and the answer then is a refusal in words, exit 3. A build that already ended is
    // said so and left as it ended. One with no process record (started before there was one) is refused rather than
    // guessed at. The log gets the cancel mark and an exit mark of 130 from here, since the build's own shell is stopped
    // before it could write one.
    "dev-rebuild-cancel": {
        done: "The rebuild is cancelled. The sandbox keeps running the image it had.",
        line: (facts) => (facts.ownSlug === undefined ? undefined : cancelLine(facts.ownSlug)),
        needs: "this sandbox does not know its own name, so it cannot name the rebuild to cancel",
        // Up to ten seconds of letting the build stop by itself before the rest is killed.
        timeoutMs: CANCEL_TIMEOUT_MS,
        path: (facts) => (facts.ownSlug === undefined ? undefined : devRebuildLogPath(facts.ownSlug)),
    },
    // The dev inner loop, run where the checkout is: compile the daemon and restart this very container. The slug is
    // this sandbox's own, never the caller's, and the answer usually never arrives — the daemon carrying it is the one
    // being restarted, which the card treats as the expected ending.
    // Named for what it does, and never for the F5 key: to anyone with a browser open that word means the page,
    // and this restarts their whole sandbox.
    "dev-restart": {
        done: "Restarted: the sandbox is running the code in that checkout.",
        line: (facts) =>
            facts.devRoot === undefined || facts.ownSlug === undefined
                ? undefined
                : `${WITH_PNPM} sh ${shellDir(facts.devRoot)}/_sandbox/sandbox/scripts/dev-restart.sh ${facts.ownSlug}`,
        needs: "only a dev sandbox launched by dev-sandbox.sh knows which checkout to restart from",
        timeoutMs: LONG_COMMAND_TIMEOUT_MS,
        path: (facts) => facts.devRoot,
    },
};

// The environment's own platform leads: a distro on a Windows PC runs sh and holds Linux paths, so reading its card's
// platform here would write PowerShell for it and send every path through a crossing it doesn't need. The card answers
// for a door this daemon has no reading of.
const doorPlatform = (door: Device | undefined, card: Capability | undefined): string | undefined =>
    door?.platform ?? (card?.kind === "device" ? card.config.platform : undefined);

// Everything a line is built from, gathered once per call. A pairing is minted only for the command that asks for one,
// so no other action mints a credential as a side effect of being run.
const commandFacts = async (services: Services, input: DeviceCommandInput, by: string | undefined): Promise<DeviceCommandFacts> => {
    const spec = DEVICE_COMMANDS[input.command];
    // Read cards and enrollments once and share across connection lookup, sibling list, and held device readings.
    const files = await readHostFiles(services);
    const [enrolled, summaries] = await Promise.all([files.enrolled(), hostSummaries(services, files)]);
    // By card, since an environment of a machine is a connection of that card rather than a card of its own; which
    // card is the enrollment's own say.
    const record = enrolled.find((entry) => entry.id === input.id);
    const connection = record === undefined ? parseHostConnection(input.id) : { card: record.card, environment: record.environment };
    const card = files.cards.find((capability) => capability.id === connection.card);
    const siblings = enrolled.filter((entry) => entry.card === connection.card);
    // Held readings only, never a fresh pull: the facts arrive at connect and a command must not wait on a laptop to
    // describe itself again before it can be sent.
    const door = heldHostDevicesFrom(summaries).find((device) => device.hostId === input.id);
    return {
        card: connection.card,
        environment: connection.environment,
        sandboxId: input.sandboxId,
        ownSlug: ownSlug(services),
        devRoot: services.config.sandbox.devRoot,
        publicUrl: services.config.sandbox.publicUrl,
        platform: doorPlatform(door, card),
        hostFacts: door?.facts,
        mode: input.mode,
        localDir: input.localDir,
        takeover: input.takeover,
        port: input.port,
        pairedDir: door?.report?.pairings.find((pairing) => pairing.sandboxId === input.sandboxId)?.localDir,
        connections: siblings.filter((entry) => services.hostHub.online(entry.id)).map((entry) => entry.environment),
        ...(spec.mints === true ? await mintSyncInstall(services, input, by) : { pairToken: undefined, pairCode: undefined }),
    };
};

// Who a pairing minted from a computer's card is named for: whoever pressed it, but on a computer let in already, whoever
// its access is named for, nobody included. The press says who changed how that computer syncs, not whose it is: the
// owner's own, or a member's, would otherwise go with the last person to touch its card. The owner's press is always the
// owner's, and a name that does not hold the access now asked for gives way to the presser's.
const mintedFor = async (services: Pick<Services, "hosts" | "members" | "ownerEmail">, id: string, mode: SyncMode, by: string | undefined): Promise<string | undefined> => {
    const records = (await services.hosts.records()).value;
    const machineId = records.find((held) => held.id === id)?.machineId;
    // Every install of that computer: a press on a PC's card may set up the distro on it.
    const named = new Set(records.flatMap(({ files, ...held }) => (files !== undefined && held.machineId === machineId ? [files.mintedBy] : [])));
    const owner = (await services.ownerEmail())?.toLowerCase();
    if (named.size === 0 || by === owner) {
        return by;
    }
    if (named.has(undefined) || named.has(owner)) {
        return named.has(undefined) ? undefined : owner;
    }
    for (const mintedBy of named) {
        if ((await pairedByProblem(services, { mode, mintedBy })) === undefined) {
            return mintedBy;
        }
    }
    return by;
};

// The pairing a sync install spends, and the code that stands for it with the mode and folder bound to it.
const mintSyncInstall = async (
    services: Services,
    input: DeviceCommandInput,
    by: string | undefined,
): Promise<{ readonly pairToken: string; readonly pairCode: string }> => {
    const mode = input.mode ?? "sync";
    const minted = services.syncPairings.mint(mode, await mintedFor(services, input.id, mode, by?.toLowerCase()));
    const files = mode === "mirror" ? {} : { syncDir: input.localDir, takeover: input.takeover };
    const pairCode = services.redeemCodes.mint({ kind: "sync", pairToken: minted.token, mode, ...files }, minted.expiresIn);
    return { pairToken: minted.token, pairCode };
};

// How this door runs this command: itself, or by crossing into the environment of the same computer that holds the
// path. `in` is a `run_command` argument the machine turns into argv (`wsl.exe --exec sh -lc <script>`), so a PC
// connected only on its Windows side still rebuilds the checkout in its distro — one connected machine is enough,
// whichever side of it the owner connected. The refusal is for what is genuinely out of reach, and it names the
// candidates when a PC has two distros and nothing says which one has the folder.
export const doorRoute = (spec: DeviceCommandSpec, facts: DeviceCommandFacts, input: DeviceCommandInput): DeviceCommandRoute => {
    const path = spec.path?.(facts);
    if (path === undefined) {
        return {};
    }
    const reach = pathReach(facts.platform, facts.hostFacts, path);
    if (reach.kind === "direct") {
        return { environment: facts.environment };
    }
    if (reach.kind === "wsl") {
        const environment = `wsl:${reach.distro}`;
        // Its own agent if it has one — a distro connected in its own right needs no interop hop, and its login shell
        // is the one the owner's tools are installed in. Crossing is the fallback for an environment with no agent.
        return facts.connections.includes(environment)
            ? { environment, connection: hostConnectionKey(facts.card, environment) }
            : { environment, in: environment };
    }
    const several =
        reach.distros.length > 1
            ? ` That PC runs ${reach.distros.join(" and ")}, and nothing here says which holds it — connect the one that does, and it answers directly.`
            : ``;
    return {
        refusal:
            `"${input.command}" runs ${path}, which "${input.id}" cannot reach: its own shell does not speak that path, ` +
            `and no environment of that computer is reachable from it.${several}`,
    };
};

// Which connection of that machine carries the call: the target environment's own agent when it has one, else the
// door the caller named, which then crosses.
const sentTo = (route: DeviceCommandRoute, id: string): string => route.connection ?? id;

// run_command answers with an exit line plus fenced stdout/stderr; success reads the exit line only, never what was
// printed.
const STDOUT_FENCE = "--- stdout ---";
const STDERR_FENCE = "--- stderr ---";

export const succeeded = (text: string): boolean => /^Exit code 0 \(success\)/m.test(text);

// One stream out of the fenced answer; absent is an empty string, which every caller treats as "say something else
// instead".
const streamOf = (text: string, fence: string): string => {
    const start = text.indexOf(fence);
    if (start === -1) {
        return "";
    }
    const rest = text.slice(start + fence.length);
    const end = [STDOUT_FENCE, STDERR_FENCE].map((other) => rest.indexOf(other)).filter((at) => at !== -1);
    return (end.length === 0 ? rest : rest.slice(0, Math.min(...end))).trim();
};

// The CLI's own sentence wins when there is one, the same words the terminal would show. On failure, stderr comes
// first, falling back to the whole answer if nothing readable came back.
export const outcomeOf = (command: DeviceCommand, answer: { text: string; refused: boolean }): DeviceCommandResult => {
    const spec = DEVICE_COMMANDS[command];
    if (answer.refused) {
        // The host agent's refusal is a value naming the switch, not an error to dress up.
        return {
            ok: false,
            refused: true,
            message: answer.text.trim() === "" ? "That device refused to run commands." : answer.text.trim(),
            output: answer.text,
        };
    }
    const out = streamOf(answer.text, STDOUT_FENCE);
    if (succeeded(answer.text)) {
        return { ok: true, refused: false, message: out === "" ? spec.done : out, output: answer.text };
    }
    const err = streamOf(answer.text, STDERR_FENCE);
    // The device took the command and it ended badly — a non-zero exit, or its own deadline. Both are this attempt's
    // outcome rather than the device's answer to being asked at all.
    return { ok: false, refused: false, message: [err, out].find((part) => part !== "") ?? answer.text.trim(), output: answer.text };
};

// The caller's word for each required field, so a refusal reads as a sentence rather than as a schema key.
const REQUIRED_WORD: Readonly<Record<"sandboxId" | "port", string>> = { sandboxId: "sandbox", port: "port" };

// Only an unreachable machine throws. Everything the machine actually answered, a refusal or a nonzero exit, comes back
// as ok: false carrying its words.
// `by`: the signed-in person who pressed it, whom a pairing it mints is named for.
export const runDeviceCommand = async (services: Services, input: DeviceCommandInput, by?: string): Promise<DeviceCommandResult> => {
    const spec = DEVICE_COMMANDS[input.command];
    // What this command cannot be run without, named in the caller's own vocabulary: a fleet-wide unpair and a port
    // switch with no port are both requests that mean nothing, not devices that refused.
    const missing = (spec.requires ?? []).filter((field) => input[field] === undefined).map((field) => REQUIRED_WORD[field]);
    if (missing.length > 0) {
        throw new ORPCError("BAD_REQUEST", { message: `"${input.command}" has to name the ${missing.join(" and the ")} it acts on.` });
    }
    const facts = await commandFacts(services, input, by);
    const route = doorRoute(spec, facts, input);
    if (route.refusal !== undefined) {
        throw new ORPCError("CONFLICT", { message: route.refusal });
    }
    const line = spec.line(facts, route);
    // A line this sandbox cannot form is a fact about where it runs, not something the device could answer.
    if (line === undefined) {
        throw new ORPCError("CONFLICT", { message: `"${input.command}" isn't available here: ${spec.needs ?? "this sandbox cannot form it"}.` });
    }
    const timeoutMs = spec.timeoutMs ?? COMMAND_TIMEOUT_MS;
    try {
        const answer = await callTool(
            services,
            sentTo(route, input.id),
            "run_command",
            // `in` only when the line has to cross: an agent old enough to reject the argument is never sent one,
            // because the same release that took `in` is the one that reports the distros the route is read from.
            { command: line, timeoutMs, ...(route.in === undefined ? {} : { in: route.in }) },
            AbortSignal.timeout(timeoutMs + CALL_SLACK_MS),
        );
        return outcomeOf(input.command, answer);
    } catch (error) {
        throw new ORPCError("CONFLICT", {
            message:
                error instanceof Error
                    ? error.message
                    : `"${input.id}" could not be reached: the device is asleep, offline, or its agent isn't running.`,
        });
    } finally {
        // A command that ran, or may have, changed the machine: the next read asks it again (device-reports.ts).
        if (spec.readsOnly !== true) {
            stalePull(input.id);
        }
    }
};
