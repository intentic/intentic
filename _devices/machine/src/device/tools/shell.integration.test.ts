import { tmpdir } from "node:os";
import { runCommand } from "./shell.js";
import { grantWith } from "../device-testing.js";

// Real processes through the login shell, on POSIX. How a run is bounded (its group ended at the deadline, its output cut in
// the middle) is the runner's, tested in @intentic/base; here is that a device's command is given to it as one.

const grant = grantWith(["shell"], { roots: tmpdir() });

// The shell exits at once, but the sleep it left holds both pipes for a minute: waiting for them to close is how
// `npm run dev &` used to hold a call until the device call's 15-minute deadline. INTENTIC_AGENT_COMMAND is what the
// keyring's record reads to say an agent's command asked (shell.ts, AGENT_COMMAND_ENV).
test("a command runs marked as the agent's, and what it leaves in the background does not hold the call open", async () => {
    const result = await runCommand({ command: 'echo "mark=$INTENTIC_AGENT_COMMAND"; sleep 60 & echo $!' }, grant);
    const [said, pid] = result.stdout.text.trim().split("\n");
    try {
        expect(said).toBe("mark=1");
        expect(result).toMatchObject({ exitCode: 0, lingering: true });
        // The call stops waiting for it; it does not kill it.
        expect(() => process.kill(Number(pid), 0)).not.toThrow();
    } finally {
        process.kill(Number(pid), "SIGKILL");
    }
});

test("a command is stopped at the timeout asked for", async () => {
    expect(await runCommand({ command: "sleep 60", timeoutMs: 200 }, grant)).toMatchObject({ exitCode: null, timedOut: true });
});
