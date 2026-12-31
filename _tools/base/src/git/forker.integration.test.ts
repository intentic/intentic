import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ForkKill, ForkRequest, ForkResponse } from "./forker.js";

// Pins the forker's survival contract against its real child half: a command whose argv is past the OS's ARG_MAX makes
// posix_spawn throw synchronously (spawn E2BIG), which must come back as that one call's failure, never as the
// forker's death — every git the daemon runs shares this one child.

const forkerModule = fileURLToPath(new URL("./forker.ts", import.meta.url));

interface ForkerProbe {
    readonly child: ChildProcess;
    readonly start: (request: Omit<ForkRequest, "id">) => { readonly id: number; readonly answer: Promise<ForkResponse> };
    readonly ask: (request: Omit<ForkRequest, "id">) => Promise<ForkResponse>;
    readonly kill: (id: number) => void;
    readonly stop: () => void;
}

const startForker = (): ForkerProbe => {
    // Bun runs the TypeScript module straight; execArgv: [] keeps the child a bare forking stub, as the runner forks it.
    const child = fork(forkerModule, { execArgv: [], stdio: ["ignore", "ignore", "inherit", "ipc"] });
    let nextId = 0;
    const waiting = new Map<number, (response: ForkResponse) => void>();
    child.on("message", (message) => {
        // SAFETY: the child is this repo's forker module, which sends only ForkResponse.
        const response = message as ForkResponse;
        waiting.get(response.id)?.(response);
        waiting.delete(response.id);
    });
    const start = (request: Omit<ForkRequest, "id">) => {
        nextId += 1;
        const id = nextId;
        const answer = new Promise<ForkResponse>((resolve) => waiting.set(id, resolve));
        child.send({ id, ...request } satisfies ForkRequest);
        return { id, answer };
    };
    return {
        child,
        start,
        ask: (request) => start(request).answer,
        kill: (id) => child.send({ kill: id } satisfies ForkKill),
        stop: () => child.kill(),
    };
};

test("an argv past ARG_MAX fails that one call (E2BIG) and the forker answers the next call", async () => {
    const probe = startForker();
    try {
        // ~8 MB of argv over an empty environment, each arg under the 128 KB single-arg cap, shaped like a land's
        // `git diff -- <every path>`. Linux's ARG_MAX is a quarter of the stack limit, 2 MB under the usual 8 MB, and
        // never more than 6 MB: past that, no machine's stack limit lets it through.
        const hugeArgs = Array.from({ length: 50_000 }, (_, index) => `generated/very/deep/path/component/file-${String(index).padStart(6, "0")}-${"x".repeat(120)}.json`);
        // Issued together, so the small call is in flight while the big one throws: a crash would take both down.
        const [big, concurrent] = await Promise.all([
            probe.ask({ command: "true", args: hugeArgs, maxBuffer: 1024 * 1024, env: {} }),
            probe.ask({ command: "echo", args: ["still-here"], maxBuffer: 1024 * 1024, env: {} }),
        ]);
        expect(big.failure?.code).toBe("E2BIG");
        expect(concurrent.failure).toBeUndefined();
        expect(concurrent.stdout.trim()).toBe("still-here");
        // And the forker is still answering afterwards, not a fresh child the runner had to restart.
        const after = await probe.ask({ command: "echo", args: ["after"], maxBuffer: 1024 * 1024, env: {} });
        expect(after.stdout.trim()).toBe("after");
        expect(probe.child.exitCode).toBeNull();
    } finally {
        probe.stop();
    }
});

// A commit or stage run a person stops (cancellableGit) forks from this child too, so the child kills for it: the one
// request named, answered `stopped` once its command has exited, and nothing else in flight.
test("a kill ends the one request it names, as stopped, and leaves a finished request's answer as it was", async () => {
    const probe = startForker();
    try {
        const limits = { maxBuffer: 1024 * 1024 };
        const hung = probe.start({ command: "sleep", args: ["30"], ...limits });
        const neighbour = probe.start({ command: "sh", args: ["-c", "sleep 0.2; echo neighbour"], ...limits });
        probe.kill(hung.id);
        // Answered at all inside the test's timeout means killed: `sleep 30` outlasts it.
        const stopped = await hung.answer;
        expect(stopped.ended).toBe("stopped");
        const spared = await neighbour.answer;
        expect(spared.ended).toBeUndefined();
        expect(spared.stdout.trim()).toBe("neighbour");
        // Already answered: a late kill reaches nothing, and the next request is answered as usual.
        const finished = await probe.ask({ command: "echo", args: ["done"], ...limits });
        probe.kill(neighbour.id);
        const after = await probe.ask({ command: "echo", args: ["after"], ...limits });
        expect(finished.ended).toBeUndefined();
        expect(after.ended).toBeUndefined();
        expect(after.stdout.trim()).toBe("after");
    } finally {
        probe.stop();
    }
});

// A `git` that is a wrapper script leaves its child holding the output after it ends; a limit that ended only the script
// would answer when the child does, which for a hang is never.
test("a command past its limit is ended with what it started, and says so", async () => {
    const probe = startForker();
    try {
        const late = await probe.ask({ command: "sh", args: ["-c", "echo begun; sleep 600; echo over"], maxBuffer: 1024 * 1024, timeout: 200 });
        expect(late.ended).toBe("timeout");
        expect(late.stdout.trim()).toBe("begun");
        const inTime = await probe.ask({ command: "echo", args: ["quick"], maxBuffer: 1024 * 1024, timeout: 5_000 });
        expect(inTime.ended).toBeUndefined();
        expect(inTime.stdout.trim()).toBe("quick");
    } finally {
        probe.stop();
    }
});

test("a command that ignores SIGTERM is killed, and its caller answered", async () => {
    const probe = startForker();
    try {
        const stubborn = await probe.ask({ command: "sh", args: ["-c", "trap '' TERM; while :; do sleep 0.2; done"], maxBuffer: 1024 * 1024, timeout: 200 });
        expect(stubborn.ended).toBe("timeout");
        expect(stubborn.failure?.message).toEqual(expect.any(String));
    } finally {
        probe.stop();
    }
    // The runner gives a command seconds between asking it to end and killing it.
}, 20_000);

test("synced baseEnv and per-request envOverrides avoid resending full env on each call", async () => {
    const probe = startForker();
    try {
        probe.child.send({
            baseEnv: { PATH: process.env["PATH"], SHARED_FLAG: "from-base", OVERRIDE_ME: "base" },
            untranslatedBaseEnv: { PATH: process.env["PATH"], SHARED_FLAG: "from-untranslated", LC_ALL: "C" },
        });
        const plain = await probe.ask({
            command: "sh",
            args: ["-c", 'printf "%s|%s" "$SHARED_FLAG" "$OVERRIDE_ME"'],
            maxBuffer: 1024 * 1024,
            envOverrides: { OVERRIDE_ME: "delta" },
        });
        expect(plain.stdout).toBe("from-base|delta");
        const untranslated = await probe.ask({
            command: "sh",
            args: ["-c", 'printf "%s|%s" "$SHARED_FLAG" "$LC_ALL"'],
            maxBuffer: 1024 * 1024,
            untranslated: true,
        });
        expect(untranslated.stdout).toBe("from-untranslated|C");
    } finally {
        probe.stop();
    }
});
