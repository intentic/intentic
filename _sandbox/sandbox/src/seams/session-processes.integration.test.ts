import { processIdentity } from "@intentic/base/proc-stat";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { endSession, sessionOf, statOf } from "./session-processes.js";

test("a /proc stat line is read past the last parenthesis, whatever the comm holds", () => {
    // pid (comm) state ppid pgrp session tty_nr tpgid flags
    expect(statOf("4242 (cargo) S 4200 4242 4100 34816 4242 4194560")).toEqual({ comm: "cargo", ppid: 4200, pgrp: 4242, session: 4100, tpgid: 4242 });
    expect(statOf("4242 (a (weird) name) S 4200 4242 4100 0 -1 4194560")).toEqual({ comm: "a (weird) name", ppid: 4200, pgrp: 4242, session: 4100, tpgid: -1 });
});

test("a process that is gone, or a line cut short, belongs to no session, rather than to session 0", () => {
    expect(sessionOf("")).toBeUndefined();
    expect(statOf("4242 (bun) S 4200 4242 4100")).toBeUndefined();
});

// `(server &)` stopped as its shell exits: the shell was listed, the server not yet born, and by the time the shell's stat
// was read it was gone, so the session looked empty and the server ran on.
test("a process started by one that left while the session was being listed is ended with it", async () => {
    const proc = await mkdtemp(join(tmpdir(), "proc-"));
    // A stat that opens only once someone reads it, and then says its process is gone.
    await mkdir(join(proc, "100"));
    execFileSync("mkfifo", [join(proc, "100", "stat")]);
    const server = spawn("sleep", ["60"]);
    const ended = once(server, "exit");
    const listed = (async () => {
        const stat = await open(join(proc, "100", "stat"), "w");
        await mkdir(join(proc, String(server.pid)));
        await writeFile(
            join(proc, String(server.pid), "stat"),
            `${String(server.pid)} (sleep) S 1 100 4100 ${"0 ".repeat(15)}${processIdentity(server.pid)?.startTimeTicks}`,
        );
        await stat.close();
        await rm(join(proc, "100"), { recursive: true });
    })();
    expect(await endSession(4100, proc, 0)).toBe(true);
    await listed;
    await ended;
});
