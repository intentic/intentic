import { readlink } from "node:fs/promises";
import { errnoCode, stderrOf } from "@intentic/base/errors";
import type { Logger } from "pino";
import { CONTAINER_SECRET_ENV } from "../env.config.js";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { DAEMON_GEN_ENV, DAEMON_ONLY_ENV, TURN_PROOF_ENV, WORKLOAD_ENV } from "../seams/workload-stamp.js";
import { countAsAgents, countAsOwn } from "../workload/workload-class.js";
import { type TmuxServer, tmuxOn } from "./servers/tmux-servers.js";

// tmux's answer for "no sessions exist": no binary, no socket, nothing listening on it, or a server holding no session.
// The last is the daemon's own normal state between boot and the first terminal (pinTmuxServer keeps an emptied server
// alive), and tmux 3.5a answers every lookup there, `list-panes -a` and an exact `-t =name` alike, with "no current
// target". Any other failure left the question unanswered and must not read as "nothing is running".
// tmux exits 1 for every failure and has no message catalogue, so its English stderr is the only thing that tells these
// apart; the two phrasebooks below are the one place this daemon reads it.
export const isNoTmuxServer = (error: unknown): boolean => {
    if (errnoCode(error) === "ENOENT") {
        return true;
    }
    // tmux 3.5a; an unmatched wording is a failed question, rethrown by every caller, never "nothing is running".
    return /no server running on |error connecting to .* \(No such file or directory\)|^no current target$/m.test(stderrOf(error) ?? "");
};

// tmux's answer for a lookup by name that found nothing: no server at all (above), or a running server without that
// session or window, which 3.5a reports as "can't find window: <name>" even for a `-t =session` lookup.
// tmux 3.5a; an unmatched wording is a failed lookup, rethrown, never a target that is gone.
export const isNoTmuxTarget = (error: unknown): boolean => isNoTmuxServer(error) || /^can't find (session|window)/m.test(stderrOf(error) ?? "");

// A tmux client that finds no server forks one, keeping the forker's mount namespace for every pane it holds; an
// isolated turn forking it first would put every terminal in that turn's worktree. The daemon forks it at boot via a
// holder session (killed right after); `exit-empty off` keeps the server alive so nothing else can win the fork.
export const HOLDER_SESSION = "intentic-server-pin";

// What the server's own environment must not hand every pane it starts (2026-10-05): netd's two sockets, which a
// server netd or an earlier daemon started holds, a daemon run's generation, which would date every pane by the run
// that happened to start the server, and every container secret (2026-10-06): a server netd forked for the owner's
// terminal before the daemon sealed its own environment holds the whole container env. The tmux sessions have their
// own sweeps.
const SCRUBBED_SERVER_ENV = [...DAEMON_ONLY_ENV, DAEMON_GEN_ENV, ...CONTAINER_SECRET_ENV];

const updateEnvironmentNames = (updateEnvironment: string): string[] =>
    updateEnvironment
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");

/**
 * The update-environment list without `held`, or undefined when it names none of them. A name on that list is copied
 * from whichever client creates a session, and UNSET in it when that client lacks it: netd's terminal client has no
 * SSH_AUTH_SOCK, so the owner's own terminals would lose the socket the server's environment gives every pane.
 */
const withoutHeldNames = (updateEnvironment: string, held: readonly string[]): string[] | undefined => {
    const names = updateEnvironmentNames(updateEnvironment);
    const kept = names.filter((name) => !held.includes(name));
    return kept.length === names.length ? undefined : kept;
};

/* EXTENSION COMMANDS IN A PERSON'S TERMINAL (2026-12-08). An enabled extension's `contributes.bin` reached a turn's PATH
   (agent/run/harness/turn-env.ts) and no terminal the owner opened: `winapp: command not found` in the editor while an
   agent in the same sandbox ran it. A pane's PATH is not the server's: tmux 3.5a hands a new pane the PATH of the client
   that made it, over the server's global environment and even over `-e PATH=…`, and netd's control client (netd
   term/mod.blood tmux_argv) carries the PATH netd itself started with. A person's shell is a non-login zsh, so
   /etc/profile.d never runs for it, and the rc files it does read are the image's, which learn of no extension without a
   rebuild. What the daemon does control is the server's `default-command`, the line tmux starts a session made with no
   command of its own with, which netd's are (shell-jail.ts uses the same line). So the daemon keeps one file, the bin
   dirs of the enabled extensions (capabilities/extension-inventory/terminal-path-sync.ts, off the same inventory a
   turn's PATH is read from, so a disabled or still-pending extension is in neither), and the line puts that file in
   front of PATH as each shell starts. A shell started after a change has it; one already open keeps the PATH it started
   with. */

// In the container's own layer, never on a volume: each boot writes it afresh. World-readable, since it names nothing
// secret; a jailed person's shell (shell-jail.ts) does not need to reach it, as the line reads it outside the jail.
export const TERMINAL_PATH_FILE = "/run/intentic/terminal/extension-path";

// `env` rather than an assignment, so the line still works where shell-jail.ts puts it after `exec` or after bwrap's
// `--`. A missing file reads as empty, and the shell starts with the PATH its client gave it.
const terminalPathPrefix = (file: string): string => `env PATH="$(cat ${shellQuote(file)} 2>/dev/null)$PATH" `;

// A program and its arguments, nothing the shell reads as more than one command: what `env` can run in its place.
const PLAIN_COMMAND = /^[\w./+-]+(?: [\w./+=-]+)*$/u;

/**
 * The server's default-command with the file's dirs in front of PATH, or undefined when it is to be left as it is:
 * already this line, empty (tmux's own default, a login shell, which rebuilds PATH from /etc/profile anyway), the jail's
 * line, or anything else that is not a plain command (an owner's own line is theirs). The jail wraps whatever this
 * leaves, so a jailed shell gets the dirs too when this ran first.
 */
export const withTerminalPath = (command: string, file: string = TERMINAL_PATH_FILE): string | undefined => {
    const prefix = terminalPathPrefix(file);
    const plain = command.trim();
    if (command.startsWith(prefix) || !PLAIN_COMMAND.test(plain)) {
        return undefined;
    }
    return `${prefix}${plain}`;
};

// Takes the daemon-only variables out of the server's global environment, and has a session made by a client whose
// environment names a conversation (an agent's shell running `tmux new-session`) carry that owner, so the reaper can
// tell the sessions an agent made by hand from a person's (system/boot/reaper.ts). `serverEnv` is what every pane gets
// from the server whoever made its session: the owner's ssh agent socket, which a turn's own pane overrides with its
// conversation's (tmux-run -e). `terminalPath`, the file of the enabled extensions' bin dirs (TERMINAL_PATH_FILE), goes
// into the line a person's shell starts with, since tmux gives a pane its client's PATH and never the server's. Only
// the container's own server gets either. Idempotent, best-effort.
export const prepareTmuxServer = async (
    logger: Logger,
    serverEnv: Readonly<Record<string, string>> = {},
    terminalPath?: string,
    server: TmuxServer = "owner",
): Promise<void> => {
    const settings: readonly (readonly string[])[] = [
        ...SCRUBBED_SERVER_ENV.map((name) => ["set-environment", "-g", "-u", name]),
        ...Object.entries(serverEnv).map(([name, value]) => ["set-environment", "-g", name, value]),
    ];
    // Unsetting a name the server never had succeeds, so a failure here is no server yet (nothing holds the names, and the
    // daemon's own pin starts one and sets them then) or a change that did not happen, which is worth a line: the names
    // include the container's secrets.
    const failed = await inOneCall(server, settings);
    if (failed === "no server") {
        return;
    }
    for (const { command, error } of failed) {
        logger.warn({ err: error, name: command.find((word) => !word.startsWith("-") && word !== "set-environment") }, "tmux: a variable of the server's environment could not be set as it should be");
    }
    // Together: each reads and writes an option of its own.
    await Promise.all([carryAgentsStamp(logger, serverEnv, server), terminalPath === undefined ? undefined : useTerminalPath(logger, terminalPath, server)]);
};

/**
 * Runs `commands` in one call of tmux, as each boot has some twenty-five for each server and a call apiece held every
 * terminal and agent up for 0.5 to 1.4 s (2026-12-31). tmux drops what follows a command that fails, so after a failure
 * each is run by itself, and those that still fail are answered.
 */
const inOneCall = async (server: TmuxServer, commands: readonly (readonly string[])[]): Promise<"no server" | readonly { readonly command: readonly string[]; readonly error: unknown }[]> => {
    try {
        await tmuxOn(server, commands.flatMap((command, index) => (index === 0 ? command : [";", ...command])), { timeout: 10_000 });
        return [];
    } catch (error) {
        if (isNoTmuxServer(error)) {
            return "no server";
        }
    }
    const failed: { readonly command: readonly string[]; readonly error: unknown }[] = [];
    for (const command of commands) {
        try {
            await tmuxOn(server, command, { timeout: 10_000 });
        } catch (error) {
            failed.push({ command, error });
        }
    }
    return failed;
};

// Has a session made by a client whose environment names a conversation carry that name on (prepareTmuxServer above).
const carryAgentsStamp = async (logger: Logger, serverEnv: Readonly<Record<string, string>>, server: TmuxServer): Promise<void> => {
    try {
        const { stdout } = await tmuxOn(server, ["show-options", "-gv", "update-environment"], { timeout: 10_000 });
        const kept = withoutHeldNames(stdout, Object.keys(serverEnv));
        if (kept !== undefined) {
            await tmuxOn(server, ["set-option", "-g", "update-environment", kept.join(" ")], { timeout: 10_000 });
        }
        // The owner's proof rides with the stamp (seams/workload-stamp.ts), so a session an agent made by hand can still
        // prove whose it is to the routes that read a conversation for a turn.
        const copied = updateEnvironmentNames(stdout);
        for (const name of [WORKLOAD_ENV, TURN_PROOF_ENV].filter((stamp) => !copied.includes(stamp))) {
            await tmuxOn(server, ["set-option", "-ga", "update-environment", name], { timeout: 10_000 });
        }
    } catch (err) {
        // No server yet: the daemon's own pin starts it from an environment that no longer holds them.
        if (!isNoTmuxServer(err)) {
            logger.warn({ err }, "tmux: sessions an agent makes by hand will not carry its conversation");
        }
    }
};

// Puts the extensions' dirs in front of a person's shell's PATH through the server's default-command; a line that is
// already so, the jail's, or the owner's own is left as it is (withTerminalPath).
const useTerminalPath = async (logger: Logger, file: string, server: TmuxServer): Promise<void> => {
    try {
        const { stdout } = await tmuxOn(server, ["show-options", "-gv", "default-command"], { timeout: 10_000 });
        const line = withTerminalPath(stdout.replace(/\n$/u, ""), file);
        if (line !== undefined) {
            await tmuxOn(server, ["set-option", "-g", "default-command", line], { timeout: 10_000 });
        }
    } catch (err) {
        // No server yet: the daemon's own pin starts it and prepares it then.
        if (!isNoTmuxServer(err)) {
            logger.warn({ err }, "tmux: new terminals will not find the extensions' commands on PATH");
        }
    }
};

// Best-effort: a container without tmux, or one where the server is already up (a daemon restart), must boot exactly as
// before; not pinning is better than failing to start. Answers whether the server stands.
export const pinTmuxServer = async (
    logger: Logger,
    serverEnv: Readonly<Record<string, string>> = {},
    terminalPath?: string,
    server: TmuxServer = "owner",
): Promise<boolean> => {
    try {
        // `-d` forks; `-A` attaches rather than erroring if a server already exists (daemon restart).
        await tmuxOn(server, ["new-session", "-A", "-d", "-s", HOLDER_SESSION], { timeout: 10_000 });
        await tmuxOn(server, ["set-option", "-g", "exit-empty", "off"], { timeout: 10_000 });
        await prepareTmuxServer(logger, serverEnv, terminalPath, server);
        await tmuxOn(server, ["kill-session", "-t", `=${HOLDER_SESSION}`], { timeout: 10_000 }).catch(() => undefined);
        logger.info({ session: HOLDER_SESSION, server }, "tmux: server pinned to the daemon's namespace");
        return true;
    } catch (err) {
        logger.warn({ err, server }, "tmux: could not pin the server; terminals fall back to fork-on-demand");
        return false;
    }
};

// Undefined means no answer to give (no such process, no namespace link); only a definite mismatch, a server predating this
// daemon, is a finding.
const tmuxServerLeaked = async (serverPid: number): Promise<{ server: string; daemon: string } | undefined> => {
    try {
        const [server, daemon] = await Promise.all([readlink(`/proc/${String(serverPid)}/ns/mnt`), readlink(`/proc/${String(process.pid)}/ns/mnt`)]);
        return server === daemon ? undefined : { server, daemon };
    } catch {
        return undefined;
    }
};

/**
 * Takes over a server the daemon's watch saw (re)appear (bootstrap/boot-sweeps.ts). The pinned server is prepared at
 * boot, but once it is gone, whichever client comes next (a panel, an agent's `tmux`, netd's terminal) forks a fresh one
 * with tmux's defaults: SSH_AUTH_SOCK back on update-environment, so every terminal netd opens has it UNSET and git over
 * ssh fails "Permission denied (publickey)" (2026-12-07); the daemon-only names unscrubbed; and `exit-empty on`, so it
 * dies with its last session and the next one starts from defaults again. Every such server is prepared as the pinned
 * one was. Only one in the daemon's own namespace is kept alive when emptied: one an isolated turn forked holds that
 * turn's mounts, and letting it exit is how terminals find the workspace again. Logged when foreign: an owner whose
 * terminals open in the wrong tree can't tell from inside one, and this is the only place that sees both sides. Never
 * rejects: every step is best-effort and logs its own failure.
 */
export const adoptTmuxServer = async (
    logger: Logger,
    serverPid: number,
    serverEnv: Readonly<Record<string, string>> = {},
    terminalPath?: string,
    server: TmuxServer = "owner",
): Promise<void> => {
    // Every pane is the server's child and counted where it is, so this is what puts agents' commands under their own limit
    // and keeps the owner's shells out of it, whoever forked the server.
    const count = server === "agents" ? countAsAgents : countAsOwn;
    count(serverPid);
    const leak = await tmuxServerLeaked(serverPid);
    if (leak === undefined) {
        try {
            await tmuxOn(server, ["set-option", "-g", "exit-empty", "off"], { timeout: 10_000 });
        } catch (err) {
            if (!isNoTmuxServer(err)) {
                logger.warn({ err }, "tmux: a server forked again will exit with its last session");
            }
        }
    } else {
        logger.error(
            { ...leak },
            "tmux: the running server is in a foreign mount namespace — terminals will open in an agent's worktree, not the workspace; restart the sandbox to reclaim it",
        );
    }
    await prepareTmuxServer(logger, serverEnv, terminalPath, server);
    // Again: netd, which moves whatever the daemon starts out of the daemon's own group, may have read it there before.
    count(serverPid);
};
