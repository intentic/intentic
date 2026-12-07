import { readlink } from "node:fs/promises";
import { errnoCode, stderrOf } from "@intentic/base/errors";
import type { Logger } from "pino";
import { forkedExec } from "@intentic/base/git";
import { CONTAINER_SECRET_ENV } from "../env.config.js";
import { DAEMON_GEN_ENV, DAEMON_ONLY_ENV, TURN_PROOF_ENV, WORKLOAD_ENV } from "../seams/workload-stamp.js";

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
    // allow(dependency-text): tmux 3.5a; an unmatched wording is a failed question, rethrown by every caller, never "nothing is running".
    return /no server running on |error connecting to .* \(No such file or directory\)|^no current target$/m.test(stderrOf(error) ?? "");
};

// tmux's answer for a lookup by name that found nothing: no server at all (above), or a running server without that
// session or window, which 3.5a reports as "can't find window: <name>" even for a `-t =session` lookup.
// allow(dependency-text): tmux 3.5a; an unmatched wording is a failed lookup, rethrown, never a target that is gone.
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

/** Whether tmux already copies the owner stamp from a creating client into each new session it makes. */
export const copiesOwnerStamp = (updateEnvironment: string): boolean => updateEnvironmentNames(updateEnvironment).includes(WORKLOAD_ENV);

/**
 * The update-environment list without `held`, or undefined when it names none of them. A name on that list is copied
 * from whichever client creates a session, and UNSET in it when that client lacks it: netd's terminal client has no
 * SSH_AUTH_SOCK, so the owner's own terminals would lose the socket the server's environment gives every pane.
 */
export const withoutHeldNames = (updateEnvironment: string, held: readonly string[]): string[] | undefined => {
    const names = updateEnvironmentNames(updateEnvironment);
    const kept = names.filter((name) => !held.includes(name));
    return kept.length === names.length ? undefined : kept;
};

// Takes the daemon-only variables out of the server's global environment, and has a session made by a client whose
// environment names a conversation (an agent's shell running `tmux new-session`) carry that owner, so the reaper can
// tell the sessions an agent made by hand from a person's (system/boot/reaper.ts). `serverEnv` is what every pane gets
// from the server whoever made its session: the owner's ssh agent socket, which a turn's own pane overrides with its
// conversation's (tmux-run -e). Idempotent, best-effort.
export const prepareTmuxServer = async (logger: Logger, serverEnv: Readonly<Record<string, string>> = {}): Promise<void> => {
    // Unsetting a name the server never had succeeds, so a failure here is no server yet (nothing holds the names) or a
    // scrub that did not happen, which is worth a line: the names include the container's secrets.
    for (const name of SCRUBBED_SERVER_ENV) {
        await forkedExec("tmux", ["set-environment", "-g", "-u", name], { timeout: 10_000 }).catch((err: unknown) => {
            if (!isNoTmuxServer(err)) {
                logger.warn({ err, name }, "tmux: a daemon-only variable could not be taken out of the server's environment");
            }
        });
    }
    for (const [name, value] of Object.entries(serverEnv)) {
        await forkedExec("tmux", ["set-environment", "-g", name, value], { timeout: 10_000 }).catch((err: unknown) => {
            // No server yet: the daemon's own pin starts one and sets it then.
            if (!isNoTmuxServer(err)) {
                logger.warn({ err, name }, "tmux: panes will not find this in the server's environment");
            }
        });
    }
    try {
        const { stdout } = await forkedExec("tmux", ["show-options", "-gv", "update-environment"], { timeout: 10_000 });
        const kept = withoutHeldNames(stdout, Object.keys(serverEnv));
        if (kept !== undefined) {
            await forkedExec("tmux", ["set-option", "-g", "update-environment", kept.join(" ")], { timeout: 10_000 });
        }
        if (!copiesOwnerStamp(stdout)) {
            await forkedExec("tmux", ["set-option", "-ga", "update-environment", WORKLOAD_ENV], { timeout: 10_000 });
        }
        // The owner's proof rides with the stamp (seams/workload-stamp.ts), so a session an agent made by hand can still
        // prove whose it is to the routes that read a conversation for a turn.
        if (!updateEnvironmentNames(stdout).includes(TURN_PROOF_ENV)) {
            await forkedExec("tmux", ["set-option", "-ga", "update-environment", TURN_PROOF_ENV], { timeout: 10_000 });
        }
    } catch (err) {
        // No server yet: the daemon's own pin starts it from an environment that no longer holds them.
        if (!isNoTmuxServer(err)) {
            logger.warn({ err }, "tmux: sessions an agent makes by hand will not carry its conversation");
        }
    }
};

// Best-effort: a container without tmux, or one where the server is already up (a daemon restart), must boot exactly as
// before; not pinning is better than failing to start.
export const pinTmuxServer = async (logger: Logger, serverEnv: Readonly<Record<string, string>> = {}): Promise<void> => {
    try {
        // `-d` forks; `-A` attaches rather than erroring if a server already exists (daemon restart).
        await forkedExec("tmux", ["new-session", "-A", "-d", "-s", HOLDER_SESSION], { timeout: 10_000 });
        await forkedExec("tmux", ["set-option", "-g", "exit-empty", "off"], { timeout: 10_000 });
        await prepareTmuxServer(logger, serverEnv);
        await forkedExec("tmux", ["kill-session", "-t", `=${HOLDER_SESSION}`], { timeout: 10_000 }).catch(() => undefined);
        logger.info({ session: HOLDER_SESSION }, "tmux: server pinned to the daemon's namespace");
    } catch (err) {
        logger.warn({ err }, "tmux: could not pin the server; terminals fall back to fork-on-demand");
    }
};

// Undefined means no answer to give (no server, no tmux, no namespace link); only a definite mismatch, a server
// predating this daemon, is a finding. `serverPid` when the caller knows it (the watch's arm, tmux-watch.ts), else tmux
// is asked.
export const tmuxServerLeaked = async (serverPid?: number): Promise<{ server: string; daemon: string } | undefined> => {
    try {
        const pid = serverPid ?? Number((await forkedExec("tmux", ["display", "-p", "#{pid}"], { timeout: 10_000 })).stdout.trim());
        if (!Number.isInteger(pid) || pid <= 0) {
            return undefined;
        }
        const [server, daemon] = await Promise.all([readlink(`/proc/${String(pid)}/ns/mnt`), readlink(`/proc/${String(process.pid)}/ns/mnt`)]);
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
export const adoptTmuxServer = async (logger: Logger, serverPid: number, serverEnv: Readonly<Record<string, string>> = {}): Promise<void> => {
    const leak = await tmuxServerLeaked(serverPid);
    if (leak === undefined) {
        try {
            await forkedExec("tmux", ["set-option", "-g", "exit-empty", "off"], { timeout: 10_000 });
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
    await prepareTmuxServer(logger, serverEnv);
};
