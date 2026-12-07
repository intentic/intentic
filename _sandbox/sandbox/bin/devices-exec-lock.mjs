// One `devices exec` run at a time per computer, from every conversation of this sandbox (devices-exec.mjs): a lock
// file per computer, written exclusively, removed by its holder's exit, and taken over from a holder that died.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";

// How often a waiter looks whether a holder killed outright (its lock left behind) is still alive.
const HOLDER_LOOK_MS = 3000;

// pid 0 and below name process groups, which kill(…, 0) answers for: never a holder.
const alive = (pid) => {
    if (!Number.isInteger(pid) || pid <= 0) {
        return false;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code === "EPERM";
    }
};

// What the lock says of its holder. One being written this instant reads as held for a few seconds, then as nobody's.
const holderOf = (path) => {
    try {
        return JSON.parse(readFileSync(path, "utf8"));
    } catch {
        // allow(silent-catch): an unreadable lock is judged by its age, and again on the next pass
        return { pid: 0, fresh: Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < 5000 };
    }
};

const releaseOnExit = (path, mine) =>
    process.on("exit", () => {
        try {
            if (readFileSync(path, "utf8") === mine) {
                rmSync(path, { force: true });
            }
        } catch {
            // allow(silent-catch): a lock already gone has nothing left to release
        }
    });

// Until the lock at `path` is removed, or `ms` pass: the holder's exit removes it (releaseOnExit), and the folder's watch
// wakes the waiter that moment. The period is for a holder killed outright, whose lock nothing removes or announces.
const lockGone = (path, ms) =>
    new Promise((done) => {
        let watcher;
        const end = () => {
            clearTimeout(timer);
            watcher?.close();
            done();
        };
        const timer = setTimeout(end, ms);
        try {
            watcher = watch(dirname(path), { persistent: false }, (_event, name) => (name === null || name === basename(path)) && end());
        } catch {
            // allow(silent-catch): a folder that cannot be watched leaves the period alone to wake the waiter
        }
        // Removed between the refused write and the watch starting, which the watch cannot hear.
        if (!existsSync(path)) {
            end();
        }
    });

// The lock at `path` for `device`, held from here until this process exits, by every conversation's `devices exec` in
// this sandbox. A second waits, saying for whom.
export const holdDevice = async (path, device, command, say) => {
    mkdirSync(dirname(path), { recursive: true });
    const mine = JSON.stringify({ pid: process.pid, conversation: process.env.INTENTIC_TURN_OWNER ?? "", command: command.slice(0, 120), since: new Date().toISOString() });
    // allow(product-polling): woken by the lock's removal (lockGone); the period only finds a holder killed outright, whose lock nothing announces.
    for (let told = false; ; await lockGone(path, HOLDER_LOOK_MS)) {
        try {
            writeFileSync(path, mine, { flag: "wx" });
            releaseOnExit(path, mine);
            return;
        } catch (error) {
            if (error.code !== "EEXIST") {
                throw error;
            }
        }
        const holder = holderOf(path);
        if (holder.fresh !== true && !alive(holder.pid)) {
            rmSync(path, { force: true });
        } else if (!told) {
            told = true;
            const who = holder.conversation ? `conversation ${holder.conversation}` : "another shell here";
            say(`▸ waiting for ${device}: ${who} runs \`${holder.command ?? "…"}\` there${holder.since ? ` (since ${holder.since})` : ""}; runs on one computer go one at a time`);
        }
    }
};
