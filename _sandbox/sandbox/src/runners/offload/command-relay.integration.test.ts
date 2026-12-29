import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import {
    offloadRef,
    RUNNER_CAPABILITIES,
    type RunnerCommand,
    type RunnerCommandFrame,
    type RunnerCommandStart,
    type RunnerFacts,
} from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { OffloadFrame } from "@intentic/sandbox-contract/schemas/offload";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { implement, ORPCError } from "@orpc/server";
import pino from "pino";
import { type OrpcLink, orpcLink } from "../../peers/orpc-link.testing.js";
import { createPeerHub } from "../../peers/peer-hub.js";
import { createRunnerCommands, type RunningCommands } from "../runner-command.js";
import { RUNNER_PEER, type RunnerAnnounced, type RunnerClient } from "../runner-peer.js";
import { createTreePool } from "./offload-trees.js";
import { relayCommand, stopRemoteCommand } from "./command-relay.js";

/* THE DROPPED LINK UNDER AN OFFLOADED RUN, as shinobi-society's omen-runner had it 55 times in 8 days (2026-12-13): the
   runner's socket dies mid-run and it redials within seconds. Both ends are real (the parent's peer hub and relay, the
   runner's held runs running a real line in a real tree); only the socket between them is a double, which drops under
   the stream at the frame the test names and redials as the test says. */

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

// The parent's repository, its snapshot parked under the run's offload ref as offload-run parks it.
const repoWith = (runId: string) => {
    const root = mkdtempSync(join(tmpdir(), "relay-parent-"));
    git(root, "init", "--quiet", "--initial-branch=main");
    git(root, "config", "user.email", "t@example.com");
    git(root, "config", "user.name", "t");
    writeFileSync(join(root, "a.txt"), "committed\n");
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "one");
    const ref = offloadRef(runId);
    git(root, "update-ref", ref, "HEAD");
    return { root, ref };
};

const commandsFor = (root: string, framesBudgetBytes?: number): RunningCommands => {
    const offloadRoot = mkdtempSync(join(tmpdir(), "relay-runner-"));
    const deps = { gitUrl: () => root, gitEnv: process.env, queue: async (line: string) => line, trees: createTreePool(offloadRoot, 1) };
    return createRunnerCommands(framesBudgetBytes === undefined ? deps : { ...deps, framesBudgetBytes });
};

const lineOf = (runId: string, ref: string, command: string, extra: Partial<RunnerCommand> = {}): RunnerCommand => ({
    runId,
    repo: "app",
    ref,
    cwd: "",
    command,
    env: {},
    exports: [],
    outputs: [],
    have: {},
    label: "cargo",
    ...extra,
});

const notHere = (): never => {
    throw new Error("not called by an offloaded run");
};

// A runner at the end of a real oRPC socket, serving the offload procedures from `commands`. Just before the first frame
// `dieAt` names, or `cutAfterMs` into a stream whatever it carried, the socket is dropped under the stream (the run
// carries on in `commands`) and `redial` runs; `attached` runs as a stream is read on; `calls` is every procedure asked,
// with what it was asked.
const runnerAt = async (commands: RunningCommands, options: { dieAt?: (frame: RunnerCommandFrame) => boolean; cutAfterMs?: number; redial?: () => void; attached?: () => void } = {}) => {
    const calls: string[] = [];
    const sent: RunnerCommandStart[] = [];
    let died = false;
    const cut = (): void => {
        if (!died) {
            died = true;
            void link.drop().then(() => options.redial?.());
        }
    };
    const dying = async function* (frames: AsyncIterable<RunnerCommandFrame>): AsyncGenerator<RunnerCommandFrame> {
        const timer = options.cutAfterMs === undefined ? undefined : setTimeout(cut, options.cutAfterMs);
        try {
            yield* dieAt(frames);
        } finally {
            clearTimeout(timer);
        }
    };
    const dieAt = async function* (frames: AsyncIterable<RunnerCommandFrame>): AsyncGenerator<RunnerCommandFrame> {
        for await (const frame of frames) {
            if (!died && options.dieAt?.(frame) === true) {
                died = true;
                await link.drop();
                options.redial?.();
                return;
            }
            yield frame;
        }
    };
    const os = implement(runnerContract);
    const link: OrpcLink<RunnerClient> = await orpcLink<RunnerClient>({
        runCommand: os.runCommand.handler(({ input, signal }) => {
            calls.push("runCommand");
            sent.push(input);
            return dying(commands.run(input, signal));
        }),
        attachCommand: os.attachCommand.handler(({ input, signal }) => {
            calls.push(`attachCommand:${String(input.after)}`);
            const followed = commands.attach(input, signal);
            if (followed === undefined) {
                throw new ORPCError("NOT_FOUND");
            }
            options.attached?.();
            return dying(followed);
        }),
        ackCommand: os.ackCommand.handler(({ input }) => {
            calls.push("ackCommand");
            commands.ack(input.runId);
            return { ok: true };
        }),
        cancelCommand: os.cancelCommand.handler(({ input }) => {
            calls.push("cancelCommand");
            commands.cancel(input.runId);
            return { ok: true };
        }),
        ping: os.ping.handler(() => ({ ok: true })),
        describe: os.describe.handler(notHere),
    });
    return { client: link.client, calls: () => [...calls], sent: () => [...sent] };
};

const holding: RunnerAnnounced = { version: "test", image: "dev", capabilities: [...RUNNER_CAPABILITIES] };

// The parent's hub as production builds it, holding whichever socket the test says the runner dialled.
const parent = () => {
    const hub = createPeerHub<RunnerClient, RunnerAnnounced, RunnerFacts, never>(RUNNER_PEER.hub, { warn: () => undefined });
    let hangUp: (() => void) | undefined;
    const dial = (client: RunnerClient | undefined, said: RunnerAnnounced = holding): void => {
        hangUp?.();
        hangUp = client === undefined ? undefined : hub.attach("rog", { client, close: () => undefined, announced: said });
    };
    return { hub, dial };
};

const relayed = async (
    hub: ReturnType<typeof parent>["hub"],
    client: RunnerClient,
    command: RunnerCommand,
    options: { signal?: AbortSignal; giveUpAfterMs?: number; quickDropMs?: number } = {},
): Promise<OffloadFrame[]> => {
    const frames: OffloadFrame[] = [];
    const context = { hub, logger: pino({ level: "silent" }), runnerId: "rog", name: "omen", signal: options.signal, giveUpAfterMs: options.giveUpAfterMs, quickDropMs: options.quickDropMs };
    for await (const frame of relayCommand(context, client, command)) {
        frames.push(frame);
    }
    return frames;
};

const stdoutOf = (frames: readonly OffloadFrame[]): string => frames.flatMap((frame) => (frame.kind === "output" && frame.stream === "stdout" ? [frame.text] : [])).join("");
const statuses = (frames: readonly OffloadFrame[]): string[] => frames.flatMap((frame) => (frame.kind === "status" ? [frame.text] : []));

const exitOf = (frames: readonly OffloadFrame[]) => {
    const exit = frames.at(-1);
    if (exit?.kind !== "exit") {
        throw new Error(`the last frame is ${JSON.stringify(exit)}, not the exit`);
    }
    return exit;
};

// Something a line waits for the test to say (`until`), or tells it (`touch`): a file, so no line races a clock.
const flag = () => {
    const path = join(mkdtempSync(join(tmpdir(), "relay-flag-")), "said");
    return { path, raise: () => writeFileSync(path, ""), raised: () => existsSync(path), until: `until [ -e ${path} ]; do sleep 0.02; done` };
};

const SIX_LINES = "for i in 1 2 3 4 5 6; do echo line$i; sleep 0.1; done; exit 7";
const atLine = (n: number) => (frame: RunnerCommandFrame) => frame.kind === "output" && frame.text.includes(`line${String(n)}`);

test("a link that drops mid-run is read through: every line once, the gap said, the real exit code, the run collected there", async () => {
    const { root, ref } = repoWith("run-relay-001");
    const commands = commandsFor(root);
    const { hub, dial } = parent();
    const second = await runnerAt(commands);
    const first = await runnerAt(commands, { dieAt: atLine(3), redial: () => dial(second.client) });
    dial(first.client);
    const frames = await relayed(hub, first.client, lineOf("run-relay-001", ref, SIX_LINES));
    expect(stdoutOf(frames)).toBe("line1\nline2\nline3\nline4\nline5\nline6\n");
    expect(exitOf(frames)).toMatchObject({ code: 7, ran: true });
    expect(exitOf(frames).failure).toBeUndefined();
    expect(statuses(frames).some((text) => text.startsWith("lost the link to omen"))).toBe(true);
    expect(statuses(frames).some((text) => text.includes("was down for"))).toBe(true);
    expect(first.sent()[0]?.reattach).toBe(true);
    expect(second.calls()[0]).toMatch(/^attachCommand:\d+$/u);
    // Its exit acknowledged, the runner holds the run no more: its tree is back in the pool.
    await waitFor(() => expect(second.calls()).toContain("ackCommand"), SETTLES);
    expect(commands.attach({ runId: "run-relay-001", after: 0 })).toBeUndefined();
});

test("an output whose pieces the drop cut comes back whole, read on from the piece the parent was at", async () => {
    const { root, ref } = repoWith("run-relay-002");
    const commands = commandsFor(root);
    const { hub, dial } = parent();
    const size = 3 * 1024 * 1024 + 17;
    const second = await runnerAt(commands);
    let pieces = 0;
    const secondPiece = (frame: RunnerCommandFrame): boolean => frame.kind === "file" && frame.data !== undefined && ++pieces === 2;
    const first = await runnerAt(commands, { dieAt: secondPiece, redial: () => dial(second.client) });
    dial(first.client);
    const frames = await relayed(hub, first.client, lineOf("run-relay-002", ref, `head -c ${String(size)} /dev/urandom > out.bin`, { outputs: ["out.bin"] }));
    const files = frames.flatMap((frame) => (frame.kind === "file" ? [frame] : []));
    const bytes = Buffer.concat(files.flatMap((frame) => (frame.data === undefined ? [] : [gunzipSync(Buffer.from(frame.data, "base64"))])));
    const end = files.find((frame) => frame.end !== undefined)?.end;
    expect(bytes.length).toBe(size);
    expect(end?.size).toBe(size);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(end?.sha256 ?? "");
    expect(exitOf(frames)).toMatchObject({ code: 0 });
    expect(second.calls()[0]).toMatch(/^attachCommand:\d+$/u);
});

test("losing the first frame and the runner's record does not authorize another run", async () => {
    const { root, ref } = repoWith("run-relay-early");
    const { hub, dial } = parent();
    const restarted = await runnerAt(commandsFor(root));
    const first = await runnerAt(commandsFor(root), { dieAt: () => true, redial: () => dial(restarted.client) });
    dial(first.client);
    const frames = await relayed(hub, first.client, lineOf("run-relay-early", ref, "echo done"));
    expect(restarted.calls()[0]).toBe("attachCommand:0");
    expect(exitOf(frames)).toMatchObject({ code: 1, ran: true, failure: expect.stringContaining("may have run") });
});

test("a runner that restarted while the link was down ends the run there, saying so after what came before the drop", async () => {
    const { root, ref } = repoWith("run-relay-003");
    const { hub, dial } = parent();
    // The runner that comes back is a fresh daemon, holding nothing.
    const restarted = await runnerAt(commandsFor(root));
    const first = await runnerAt(commandsFor(root), { dieAt: atLine(3), redial: () => dial(restarted.client) });
    dial(first.client);
    const frames = await relayed(hub, first.client, lineOf("run-relay-003", ref, SIX_LINES));
    // A machine too busy to read the lines apart may have had the third in the same frame as the ones before it.
    expect("line1\nline2\n").toStartWith(stdoutOf(frames));
    expect(exitOf(frames)).toMatchObject({ code: 1, ran: true });
    expect(exitOf(frames).failure).toMatch(/restarted while the link was down and no longer holds this run/u);
});

test("a runner that never comes back ends the run when the wait runs out, and a stop pressed while it is away reaches it on its return", async () => {
    const { root, ref } = repoWith("run-relay-004");
    const commands = commandsFor(root);
    const { hub, dial } = parent();
    const first = await runnerAt(commands, { dieAt: atLine(2), redial: () => dial(undefined) });
    dial(first.client);
    const gone = await relayed(hub, first.client, lineOf("run-relay-004", ref, "echo line1; sleep 0.2; echo line2; sleep 30"), { giveUpAfterMs: 300 });
    expect(exitOf(gone)).toMatchObject({ code: 1, ran: true });
    expect(exitOf(gone).failure).toMatch(/its runner has not come back in .*, so this run stops waiting for it/u);

    // The caller's stop while the runner is away is owed to it, and the line there stops once it dials back in: the run,
    // which nobody reads again, goes with its tree as it ends (unstopped, it would sleep on, then wait for its parent).
    stopRemoteCommand(hub, "rog", "run-relay-004");
    const back = await runnerAt(commands);
    dial(back.client);
    await waitFor(() => expect(back.calls()).toContain("cancelCommand"), SETTLES);
    await waitFor(() => expect(commands.attach({ runId: "run-relay-004", after: 0 })).toBeUndefined(), SETTLES);
});

test("a stop pressed while the runner is away ends the wait at once, as a stopped run", async () => {
    const { root, ref } = repoWith("run-relay-005");
    const { hub, dial } = parent();
    const stop = new AbortController();
    const first = await runnerAt(commandsFor(root), {
        dieAt: atLine(2),
        redial: () => {
            dial(undefined);
            setTimeout(() => stop.abort(), 50);
        },
    });
    dial(first.client);
    // Unstopped, the wait would run its ten minutes and end as a runner gone (code 1).
    const frames = await relayed(hub, first.client, lineOf("run-relay-005", ref, "echo line1; sleep 0.2; echo line2; sleep 30"), { signal: stop.signal });
    expect(exitOf(frames)).toMatchObject({ code: 143 });
    expect(exitOf(frames).failure).toMatch(/^stopped while the link to omen was down/u);
});

// The runner lets a run's oldest frames go past its budget and stands one frame in for them; the parent counted that frame
// as one, so after output past the budget piled up during one drop, the next drop read on from too early: lines came
// twice, and an output's pieces were appended twice and failed its sha256.
test("output past the runner's budget during a drop is skipped once, and a second drop reads on from where the parent really is", async () => {
    const { root, ref } = repoWith("run-relay-007");
    const commands = commandsFor(root, 64 * 1024);
    const { hub, dial } = parent();
    const filled = flag();
    const read = flag();
    const last = flag();
    const third = await runnerAt(commands, { attached: () => last.raise() });
    const second = await runnerAt(commands, { attached: () => read.raise(), dieAt: (frame) => frame.kind === "output" && frame.text.includes("middle-mark"), redial: () => dial(third.client) });
    // Back only once the filler is far past the budget.
    const back = async (): Promise<void> => {
        await waitFor(() => expect(filled.raised()).toBe(true), SETTLES);
        dial(second.client);
    };
    const first = await runnerAt(commands, { dieAt: (frame) => frame.kind === "output" && frame.text.includes("begin-mark"), redial: back });
    dial(first.client);
    const filler = Array.from({ length: 2_000 }, (_, index) => `filler-${String(index).padStart(4, "0")} ${"0".repeat(200)}\n`).join("");
    const line = `echo begin-mark; for i in $(seq 0 1999); do printf 'filler-%04d %0200d\\n' $i 0; done; touch ${filled.path}; ${read.until}; echo middle-mark; ${last.until}; echo tail-mark; exit 3`;
    const frames = await relayed(hub, first.client, lineOf("run-relay-007", ref, line));
    const stdout = stdoutOf(frames);
    expect(statuses(frames).some((text) => text.includes("too many to keep on the runner"))).toBe(true);
    // What came is the run's output from some point on, each piece once, through the second drop to the end.
    expect(stdout.endsWith("middle-mark\ntail-mark\n")).toBe(true);
    expect(`begin-mark\n${filler}middle-mark\ntail-mark\n`.endsWith(stdout)).toBe(true);
    expect(exitOf(frames)).toMatchObject({ code: 3, ran: true });
    expect(third.calls()[0]).toMatch(/^attachCommand:\d+$/u);
});

// A long silent stretch (a compile printing nothing for minutes) spanning several drops: each stream died empty, and the
// sixth such drop ended a run still running there as a runner that "keeps dropping this run's stream as soon as it is
// opened".
test("a silent run read through more drops than the empty re-attach limit, each long after its stream opened, still ends with its real exit", async () => {
    const { root, ref } = repoWith("run-relay-008");
    const commands = commandsFor(root);
    const { hub, dial } = parent();
    const over = flag();
    let next = await runnerAt(commands, { attached: () => over.raise() });
    for (let index = 0; index < 9; index += 1) {
        const following = next;
        next = await runnerAt(commands, { cutAfterMs: 20, redial: () => dial(following.client) });
    }
    dial(next.client);
    const frames = await relayed(hub, next.client, lineOf("run-relay-008", ref, `echo begin; ${over.until}; echo end; exit 5`), { quickDropMs: 1 });
    expect(stdoutOf(frames)).toBe("begin\nend\n");
    expect(exitOf(frames)).toMatchObject({ code: 5, ran: true });
    expect(statuses(frames).filter((text) => text.startsWith("lost the link to omen"))).toHaveLength(9);
});

// A runner whose hello does not name `held-commands` loses the run with its socket, as every run did before: the relay
// waits for nothing and says nothing, and the route's own catch sentences the failure (offload.routes.ts).
test("on a runner whose build cannot hold a run, a drop fails the run at once, as before", async () => {
    const { root, ref } = repoWith("run-relay-006");
    const { hub, dial } = parent();
    const first = await runnerAt(commandsFor(root), { dieAt: atLine(2) });
    dial(first.client, { version: "1.420.0", image: "dev", capabilities: ["sync-keeps-work", "pinned-turns"] });
    await expect(relayed(hub, first.client, lineOf("run-relay-006", ref, SIX_LINES))).rejects.toThrow();
    expect(first.sent()[0]?.reattach).toBeUndefined();
});
