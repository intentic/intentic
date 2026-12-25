import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { type AcpProcess, spawnAcpProcess, stopAcpProcess } from "./acp-spawn.js";

let dir: string | undefined;
let agent: AcpProcess | undefined;

afterEach(() => {
    agent?.child.kill("SIGKILL");
    agent = undefined;
    if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
        dir = undefined;
    }
});

/* An ACP agent is often a wrapper (`npx some-agent`) whose real agent, and the MCP servers that agent starts, are its
   children. Signalling the wrapper alone left them running (2026-11-24); the agent now leads a process group of its own,
   and stopping it ends the group. */

// A zombie has ended too: the grandchild is orphaned once the wrapper dies, and collecting it is PID 1's job. A sandbox
// runs docker-init there, which collects; CI's job container runs `tail -f /dev/null`, which never does, so a signal-0
// probe read every killed grandchild there as still running.
const alive = (pid: number): boolean => {
    let stat: string;
    try {
        stat = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
    } catch {
        return false;
    }
    // The state follows the command, which is in parentheses and may hold any character, the last ")" included.
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3) !== "Z";
};

// A wrapper standing in for npx: it starts a grandchild, writes its pid where the test reads it, and waits.
const wrapperAgent = (prelude: string) => {
    dir = mkdtempSync(join(tmpdir(), "acp-tree-"));
    const pidFile = join(dir, "grandchild");
    const command = join(dir, "agent");
    writeFileSync(command, `#!/bin/sh\n${prelude}\nsleep 60 &\necho $! > ${pidFile}\nwait\n`);
    chmodSync(command, 0o755);
    return { command, pidFile };
};

describe.skipIf(process.platform !== "linux")("stopping an ACP agent", () => {
    test.each([
        ["a wrapper's grandchild ends with it", "true", undefined],
        // `trap "" TERM` is inherited by the grandchild too, so only the SIGKILL that follows the grace ends either.
        ["a tree that ignores SIGTERM is killed once the grace is up", `trap "" TERM`, 200],
    ] as const)("%s", async (_title, prelude, graceMs) => {
        const { command, pidFile } = wrapperAgent(prelude);
        const started = spawnAcpProcess({ argv: [command], env: {} }, dir ?? tmpdir());
        agent = started;
        const pid = await waitFor(() => {
            expect(existsSync(pidFile)).toBe(true);
            return Number(readFileSync(pidFile, "utf8").trim());
        }, { timeout: 3_000 });
        const closed = once(started.child, "close");
        stopAcpProcess(started, graceMs);
        await closed;
        await waitFor(() => expect(alive(pid)).toBe(false), { timeout: 3_000 });
    });
});
