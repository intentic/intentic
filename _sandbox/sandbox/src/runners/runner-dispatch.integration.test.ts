import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { runnerContract } from "@intentic/sandbox-contract/contracts/runner.contract";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { RESUME_NOTES } from "@intentic/sandbox-contract/events/resume";
import { RUNNER_CAPABILITIES, type RunnerFacts, runnerIncomingRef, type RunnerSync, type RunnerSyncLine, type RunnerTurn } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { type PageMediaFile, pageMediaScript } from "@intentic/sandbox-contract/text/pages";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { implement, ORPCError } from "@orpc/server";
import pino from "pino";
import { openSpawnedChild } from "../agent/subagents/subagents.js";
import { progressOf } from "../agent/subagents/waiting/wait-progress.js";
import { noteRunnerLink, ROSTER } from "../conversations/actor/subagent-roster.js";
import { memoryFleet } from "../conversations/registry/agents-registry.testing.js";
import type { ConversationWorktree } from "../conversations/worktrees/worktrees.js";
import type { RoutedTurn } from "../seams/turn-starter.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { memorySettingsStore } from "../harness/route-stores.testing.js";
import { opt } from "../opt.js";
import { type OrpcLink, orpcLink } from "../peers/orpc-link.testing.js";
import { createPeerHub } from "../peers/peer-hub.js";
import { privacySliceFake } from "../privacy/privacy-slice.testing.js";
import { sha256Of } from "../workspace/files/stored/stored-artifacts.js";
import { openRecorded, pageMediaKeyPath, verifiedPageMedia } from "../workspace/files/stored/stored-page-media.js";
import { PAGES_DIR } from "../workspace/files/stored/stored-pages.js";
import { drainRunner, resetRunnerDrainsForTest } from "./fleet/runner-drain.js";
import { createRemoteTurns, type RemoteTurns } from "./held-turns/remote-turns.js";
import { sweepArtifactsHome } from "./held-turns/runner-artifacts.js";
import type { RunnerLinkLost } from "./held-turns/runner-relay.js";
import { type DispatchedChild, dispatchRemoteTurn, type DispatchServices, refusedAsOutdated, RUNNER_PREP_FAILED } from "./runner-dispatch.js";
import { RUNNER_PEER, type RunnerAnnounced, type RunnerClient } from "./runner-peer.js";
import { turnOf } from "./runner-service.js";

/* One turn dispatched to a runner and what comes home of it. Both ends are real (the parent's peer hub, the runner's
   held-turn registry) over a real oRPC socket; the runner's git, files and provider are the test's. */

const worktree: ConversationWorktree = { cwd: "/nowhere", branch: "agent/c1", repos: [{ repo: "root", base: "abc" }], fence: undefined, elsewhere: [] };

const delta = (text: string): AgentEvent => ({ kind: "delta", text });
const done: AgentEvent = { kind: "done" };
const ENDLESS = [delta("a"), ...Array.from({ length: 50 }, (_, index) => delta(`more ${index}`))];

const work = (frames: readonly AgentEvent[]): string[] => frames.flatMap((frame) => (frame.kind === "delta" ? [frame.text] : []));
const noticesOf = (frames: readonly AgentEvent[]): string[] => frames.flatMap((frame) => (frame.kind === "agent_notice" ? [frame.text] : []));
const errors = (frames: readonly AgentEvent[]): string[] => frames.flatMap((frame) => (frame.kind === "error" ? [frame.message] : []));

const dirs: string[] = [];
const tempDir = async (): Promise<string> => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "runner-dispatch-")));
    dirs.push(dir);
    return dir;
};
afterEach(async () => {
    resetRunnerDrainsForTest();
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

// A turn on the runner whose frames the test hands in; a Stop that reaches it ends it.
const scriptedTurn = (frames: readonly AgentEvent[]) =>
    async function* (signal?: AbortSignal): AsyncGenerator<AgentEvent> {
        for (const frame of frames) {
            await new Promise((resolve) => setImmediate(resolve));
            if (signal?.aborted === true) {
                return;
            }
            yield frame;
        }
    };

interface RunnerOptions {
    // The runner's own registry of held turns; one of its own (a runner that knows of no earlier turn) unless said.
    readonly turns?: RemoteTurns;
    // How many frames into a stream the socket is dropped under it (the turn carries on in `turns`), and what runs then.
    readonly dieAfter?: number;
    readonly redial?: () => void;
    // A build without the held-turn procedures, which answers them NOT_FOUND as any unknown procedure is.
    readonly old?: boolean;
    readonly pages?: Readonly<Record<string, string>>;
    readonly pictures?: Readonly<Record<string, string | Buffer>>;
    // Files in the conversation's checkout there, by checkout-relative path.
    readonly checkout?: Readonly<Record<string, string>>;
    // What its artifacts folder lists as the turn's, with the size it reports.
    readonly artifacts?: readonly { path: string; size: number; mode?: number }[];
    readonly outputs?: readonly { repo: string; path: string; size: number; mode?: number }[];
    // What a file in the artifacts folder holds by the time its later pieces are read (one that changed under the copy).
    readonly changedAfterFirst?: Readonly<Record<string, Buffer>>;
    // What a push does on the runner's side (delivering a ref, or hanging), before it answers.
    readonly onPush?: () => Promise<unknown>;
    // Each page's media files, by page path.
    readonly media?: Readonly<Record<string, readonly (Buffer | undefined)[]>>;
    // The lines a pull says before its outcome.
    readonly pullLines?: readonly RunnerSyncLine[];
    // What its runTurn answers instead of running the turn: the runner's own refusal.
    readonly refuse?: string;
    // Why it will not take the parent's rules.
    readonly refuseRules?: string;
}

const runnerAt = async (script: readonly AgentEvent[], options: RunnerOptions = {}) => {
    const { turns = createRemoteTurns() } = options;
    const calls: string[] = [];
    const received: RunnerTurn[] = [];
    const syncs: RunnerSync[] = [];
    // Each time the parent's rules came: the shield mode they said, and what had been asked by then.
    const ruled: { readonly shield: string; readonly after: readonly string[] }[] = [];
    const dying = async function* (frames: AsyncIterable<AgentEvent>): AsyncGenerator<AgentEvent> {
        let seen = 0;
        for await (const frame of frames) {
            if (seen === options.dieAfter) {
                await link.drop();
                options.redial?.();
                return;
            }
            seen += 1;
            yield frame;
        }
    };
    const found = <T>(value: T | undefined): T => {
        if (value === undefined || options.old === true) {
            throw new ORPCError("NOT_FOUND");
        }
        return value;
    };
    const os = implement(runnerContract);
    const link: OrpcLink<RunnerClient> = await orpcLink<RunnerClient>({
        heldTurn: os.heldTurn.handler(({ input }) => {
            calls.push("heldTurn");
            return found(turns.held(input.conversationId));
        }),
        attachTurn: os.attachTurn.handler(({ input }) => {
            calls.push(`attachTurn:${input.after}`);
            return dying(found(turns.follow(input.conversationId, input.after)));
        }),
        runTurn: os.runTurn.handler(({ input }) => {
            calls.push("runTurn");
            received.push(input);
            if (options.refuse !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: options.refuse });
            }
            return dying(turns.start(input.conversationId, scriptedTurn(script)) ?? (async function* () {})());
        }),
        syncWorkspace: os.syncWorkspace.handler(async function* ({ input }): AsyncGenerator<RunnerSyncLine> {
            calls.push(`sync:${input.op}`);
            syncs.push(input);
            if (input.op === "push") {
                await options.onPush?.();
            } else {
                yield* options.pullLines ?? [];
            }
            yield { kind: "done", ok: true };
        }),
        ackTurn: os.ackTurn.handler(({ input }) => {
            turns.ack(input.conversationId, input.after);
            return { ok: true };
        }),
        interrupt: os.interrupt.handler(({ input }) => {
            calls.push("interrupt");
            turns.interrupt(input.conversationId);
            return { ok: true };
        }),
        readPage: os.readPage.handler(({ input }) => ({ html: found(options.pages?.[input.path]) })),
        readArtifact: os.readArtifact.handler(({ input }) => {
            calls.push(`readArtifact:${input.path}`);
            const bytes = Buffer.from(found(input.conversationId !== undefined ? options.checkout?.[input.path] : options.pictures?.[input.path]));
            const listed = input.conversationId === undefined ? options.artifacts?.find((file) => file.path === input.path) : options.outputs?.find((file) => file.repo === input.repo && file.path === input.path);
            if (sha256Of(bytes) === input.have) {
                return input.offset === undefined ? opt("mode", listed?.mode) : { size: bytes.length, ...opt("mode", listed?.mode) };
            }
            if (input.offset === undefined) {
                return { bytesBase64: bytes.toString("base64"), ...opt("mode", listed?.mode) };
            }
            const now = input.offset > 0 ? (options.changedAfterFirst?.[input.path] ?? bytes) : bytes;
            const piece = now.subarray(input.offset, input.offset + (input.length ?? now.length));
            return { bytesBase64: piece.toString("base64"), size: now.length, ...opt("sha256", input.offset === 0 ? sha256Of(bytes) : undefined), ...opt("mode", listed?.mode) };
        }),
        listArtifacts: os.listArtifacts.handler(() => {
            calls.push("listArtifacts");
            return { files: found(options.artifacts ?? []).map((file) => ({ ...file, mtimeMs: 0, mode: file.mode ?? 0o644 })) };
        }),
        listOutputs: os.listOutputs.handler(() => {
            calls.push("listOutputs");
            return { files: (options.outputs ?? []).map((file) => ({ ...file, mtimeMs: 0, mode: file.mode ?? 0o644 })) };
        }),
        readPageMedia: os.readPageMedia.handler(({ input }) => {
            const bytes = found(options.media?.[input.page]?.[input.index]);
            return {
                bytesBase64: bytes.subarray(input.offset, input.offset + input.length).toString("base64"),
                size: bytes.length,
                ...opt("sha256", input.offset === 0 ? sha256Of(bytes) : undefined),
            };
        }),
        followRules: os.followRules.handler(({ input }) => {
            ruled.push({ shield: input.privacy.mode, after: [...calls] });
            if (options.refuseRules !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: options.refuseRules });
            }
            return { ok: true };
        }),
        ping: os.ping.handler(() => ({ ok: true })),
    });
    return { client: link.client, ruled: () => [...ruled], calls: () => [...calls], received: () => [...received], syncs: () => [...syncs] };
};

// The parent's side as production builds it, its hub holding whichever socket the test says the runner dialled; `said`
// is what the runner's hello claimed.
const parent = (at: { readonly root?: string; readonly history?: string; readonly checkout?: string; readonly said?: RunnerAnnounced } = {}) => {
    const hub = createPeerHub<RunnerClient, RunnerAnnounced, RunnerFacts, never>(RUNNER_PEER.hub, { warn: () => undefined });
    let hangUp: (() => void) | undefined;
    const dial = (client: RunnerClient | undefined): void => {
        hangUp?.();
        hangUp =
            client === undefined
                ? undefined
                : hub.attach("rog", { client, close: () => undefined, announced: at.said ?? { version: "test", image: "dev", capabilities: [...RUNNER_CAPABILITIES] } });
    };
    const services: DispatchServices = {
        runnerHub: hub,
        logger: pino({ level: "silent" }),
        // Git on a path that is not a repository fails, which the dispatch reads as nothing to move.
        agentWorktrees: { mainDir: () => "/nowhere", worktreeDir: () => at.checkout ?? "/nowhere", settleSubmodules: async () => undefined },
        workspace: { root: at.root ?? "/nowhere" },
        config: { historyRoot: at.history ?? "/nowhere" },
        sandboxSettings: memorySettingsStore(),
        privacyShield: privacySliceFake({ policy: { mode: "off" } }).privacyShield,
        guardrails: guardrailsAt(),
        principalChain: async () => ({ kind: "open" }),
    };
    // The runners the link moves through, the first one dialled: each drops where its `dieAfter` says and the next dials in.
    const through = async (...runners: readonly (readonly [readonly AgentEvent[], RunnerOptions?])[]) => {
        const built: Awaited<ReturnType<typeof runnerAt>>[] = [];
        for (const [script, options] of runners.toReversed()) {
            const [next] = built;
            built.unshift(await runnerAt(script, { redial: () => dial(next?.client), ...options }));
        }
        dial(built[0]?.client);
        return built;
    };
    return { services, dial, leave: () => dial(undefined), through };
};

interface Asked {
    readonly signal?: AbortSignal;
    readonly child?: () => Promise<DispatchedChild>;
    // A follow-up turn's own: the conversation's session so far.
    readonly sessionId?: string;
    readonly agent?: string;
    // A person pressed to send it though memory is short.
    readonly pressed?: true;
    readonly turn?: Partial<RoutedTurn>;
    // Runs as each frame arrives, the dispatch held until it settles.
    readonly onFrame?: (frame: AgentEvent) => unknown;
}

const dispatched = async (services: DispatchServices, asked: Asked = {}): Promise<AgentEvent[]> => {
    const frames: AgentEvent[] = [];
    for await (const event of dispatchRemoteTurn(
        services,
        {
            conversationId: "c1",
            prompt: "do the thing",
            agent: asked.agent ?? "claude",
            harness: "native",
            placement: { kind: "runner", id: "rog" },
            ...opt("sessionId", asked.sessionId),
            ...opt("pressed", asked.pressed),
            ...asked.turn,
        },
        "rog",
        worktree,
        asked.signal,
        asked.child,
    )) {
        await asked.onFrame?.(event);
        frames.push(event);
    }
    return frames;
};

test("an offline runner is a readable error frame and a closed turn, not a hang", async () => {
    const frames = await dispatched(parent().services);
    expect(errors(frames)).toEqual([expect.stringContaining('The runner "rog" is offline')]);
    expect(frames.at(-1)).toEqual(done);
});

test("a runner takes this sandbox's rules before its workspace is touched, and one that does not take them runs nothing", async () => {
    const taking = parent();
    const [ruled] = await taking.through([[delta("a"), done]]);
    expect(work(await dispatched(taking.services))).toEqual(["a"]);
    expect(ruled?.ruled()).toEqual([{ shield: "off", after: ["heldTurn"] }]);

    const refusing = parent();
    const [runner] = await refusing.through([[delta("a"), done], { refuseRules: "the disk is read-only" }]);
    const frames = await dispatched(refusing.services);
    expect(errors(frames)).toEqual([expect.stringContaining("the disk is read-only")]);
    expect(errors(frames)[0]).toStartWith(RUNNER_PREP_FAILED);
    expect(frames.at(-1)).toEqual(done);
    expect(runner?.calls()).not.toContain("sync:pull");
    expect(runner?.calls()).not.toContain("runTurn");
});

// 2026-12-28 (desert-qfcc): the refusal told the owner to trust Devin in a shield that was off and trusted it already.
test("a turn an older runner's own privacy shield turned away says so, and points at no setting here", async () => {
    const refusal: AgentEvent = { kind: "error", code: "privacy-unshielded", message: "trust Devin in Sandbox ▸ Privacy shield", own: true };
    const older = parent({ said: { version: "1.486.0", image: "dev", capabilities: RUNNER_CAPABILITIES.filter((capability) => capability !== "parent-rules") } });
    const [runner] = await older.through([[refusal, done]]);
    const frames = await dispatched(older.services, { agent: "devin" });
    expect(runner?.ruled()).toEqual([]);
    expect(frames.filter((frame) => frame.kind === "error")).toEqual([
        { kind: "error", code: "runner-unfit", message: expect.stringMatching(/"rog" runs an older build \(1\.486\.0\) with a privacy shield of its own, which turned Devin away/u) },
    ]);
    expect(errors(frames)[0]).toStartWith(RUNNER_PREP_FAILED);

    // One that runs by this sandbox's shield speaks for it.
    const following = parent();
    await following.through([[refusal, done]]);
    expect(await dispatched(following.services, { agent: "devin" })).toContainEqual(refusal);
});

// 2026-11-04: the runner's socket died mid-turn, it redialled within seconds, and the turn carried on there.
test("a link that drops mid-turn is read through: every frame once, the gap said, the branch pushed on the new socket", async () => {
    const turns = createRemoteTurns();
    const { services, through } = parent();
    const script = [delta("a"), delta("b"), delta("c"), done];
    const [first, second] = await through([script, { turns, dieAfter: 1 }], [script, { turns }]);
    const frames = await dispatched(services);
    expect(work(frames)).toEqual(["a", "b", "c"]);
    expect(frames.filter((frame) => frame.kind === "done")).toHaveLength(1);
    expect(noticesOf(frames)).toEqual([expect.stringContaining("was down for")]);
    expect(first?.calls()).toEqual(["heldTurn", "sync:pull", "runTurn"]);
    // Pushed as `done` arrived, and again by the backstop.
    expect(second?.calls()).toEqual(["heldTurn", "attachTurn:1", "sync:push", "listArtifacts", "listOutputs", "sync:push"]);
});

// A first pull, or one after days away, is minutes of a turn that has said nothing; and the runner lets go of every
// repository its parent does not name (runners/mirror/mirror-tree.ts foreignRepos).
test("a pull tells the runner every repository the parent has, and the turn says it is under way until it is done", async () => {
    const root = await mkdtemp(join(tmpdir(), "dispatch-repos-"));
    for (const repo of ["engine", "apps/site"]) {
        await mkdir(join(root, repo, ".git"), { recursive: true });
    }
    const { services, through } = parent({ root });
    const [runner] = await through([[delta("a"), done]]);
    const frames = await dispatched(services);
    expect(runner?.syncs().map((sync) => [sync.op, sync.workspaceRepos])).toEqual([
        ["pull", ["root", "apps/site", "engine"]],
        ["push", undefined],
        ["push", undefined],
    ]);
    expect(frames.flatMap((frame) => (frame.kind === "agent_status" ? [frame.text] : [])).slice(0, 2)).toEqual([expect.stringContaining("up to date"), null]);
});

// 2026-11-24: ginger-v2nz ran on a runner built three days before the sync that keeps a failed turn's work, and lost its
// edits to 176 files twice. A runner whose hello names no such guarantee gets no turn: what it held comes home, nothing
// is pulled or run there, and the refusal reads as a failed preparation, so a spawned child goes on here by itself.
test("a runner whose build lacks the sync guarantees is refused before its pull", async () => {
    const { services, through } = parent({ said: { version: "1.420.0", image: "dev" } });
    const [runner] = await through([[delta("never"), done]]);
    const frames = await dispatched(services);
    expect(runner?.calls()).toEqual(["heldTurn", "sync:push"]);
    expect(work(frames)).toEqual([]);
    expect(errors(frames)[0]).toStartWith(RUNNER_PREP_FAILED);
    expect(frames.at(-1)).toEqual(done);
});

// 2026-12-28 (breeze-4vhr): two messages from other conversations and a Continue each died on a runner one release behind,
// while that release sat downloaded on its machine.
describe("a turn its runner's build would run without its role, permissions or resume context", () => {
    const WAKE: Partial<RoutedTurn> = { resume: "continued" };
    const OLDER: RunnerAnnounced = { version: "1.485.0", image: "dev", capabilities: RUNNER_CAPABILITIES.filter((capability) => capability !== "turn-policy") };

    test("has the runner updated, says so while it waits, and runs on the build it comes back with", async () => {
        const said = { ...OLDER };
        const { services, dial, through } = parent({ said });
        const [before] = await through([[delta("never"), done]]);
        const after = await runnerAt([delta("a"), done]);
        const asked: string[] = [];
        const frames = await dispatched(
            {
                ...services,
                async *updateRunner(runnerId, conversationId) {
                    asked.push(`${runnerId}:${conversationId}`);
                    yield "updating";
                    yield "updating";
                    Object.assign(said, { version: "1.487.0", capabilities: [...RUNNER_CAPABILITIES] });
                    dial(after.client);
                    return { updated: true };
                },
            },
            { turn: WAKE },
        );
        expect(asked).toEqual(["rog:c1"]);
        expect(work(frames)).toEqual(["a"]);
        expect(errors(frames)).toEqual([]);
        expect(before?.calls()).not.toContain("runTurn");
        expect(after.received()).toHaveLength(1);
        const waits = frames.flatMap((frame) => (frame.kind === "agent_status" && frame.key === "runner-update" ? [frame.text] : []));
        expect(waits).toEqual([expect.stringContaining("Updating the runner"), null]);
    });

    test("ends refused, saying why no update helped, and is asked for one only once", async () => {
        const { services, through } = parent({ said: OLDER });
        const [runner] = await through([[delta("never"), done]]);
        let asked = 0;
        const ending = async (ended: { readonly updated: true } | { readonly updated: false; readonly why: string }) => {
            const frames = await dispatched(
                {
                    ...services,
                    async *updateRunner() {
                        asked += 1;
                        yield "updating";
                        return ended;
                    },
                },
                { turn: WAKE },
            );
            const [message = ""] = errors(frames);
            expect(refusedAsOutdated(message)).toBe(true);
            expect(frames.find((frame) => frame.kind === "error")).toMatchObject({ code: "runner-unfit" });
            return message;
        };
        expect(await ending({ updated: false, why: "Its release channel has no newer build yet." })).toContain("no newer build yet");
        expect(asked).toBe(1);
        // One that came back still too old.
        expect(await ending({ updated: true })).toContain("(1.485.0)");
        expect(asked).toBe(2);
        expect(runner?.calls()).not.toContain("runTurn");
    });

    test("a turn stopped as it waits ends without a failure", async () => {
        const { services, through } = parent({ said: OLDER });
        await through([[delta("never"), done]]);
        const stop = new AbortController();
        const frames = await dispatched(
            {
                ...services,
                async *updateRunner() {
                    yield "updating";
                    stop.abort();
                    return undefined;
                },
            },
            { turn: WAKE, signal: stop.signal },
        );
        expect(errors(frames)).toEqual([]);
        expect(frames.at(-1)).toEqual(done);
    });
});

// Said once it is connected: a turn begun before its hello was let through (sign-ins/reach.ts), and would be refused there
// as not connected. A child the sandbox placed goes on here by the prefix.
test("a runner on a build that cannot use the turn's sign-in is sent nothing, and says to update it", async () => {
    const { services, through } = parent({ said: { version: "1", image: "dev", capabilities: ["sync-keeps-work", "pinned-turns"] } });
    const [runner] = await through([[delta("never"), done]]);
    const frames = await dispatched(services, { agent: "gemini" });
    expect(runner?.calls()).not.toContain("runTurn");
    expect(errors(frames)[0]).toStartWith(RUNNER_PREP_FAILED);
    expect(errors(frames)[0]).toContain("Google sign-in");
    expect(work(await dispatched(services))).toEqual(["never"]);
});

// The work a runner's pull reports (left over by the last turn, or set aside by an older build and sent home) is said in
// the conversation, not only in the log, with a commit and a command for what came home.
// The runner's own memory door judges a turn placed there, so a press that stopped at this sandbox was asked again by it.
test("a press to send though memory is short goes with the turn, and is that turn's word on the runner", async () => {
    const { services, through } = parent();
    const [runner] = await through([[done]]);
    await dispatched(services, { pressed: true });
    await dispatched(services);
    expect(runner?.received().map((sent) => turnOf(sent).turn?.pressed)).toEqual([true, undefined]);
});

test("the turn's behavioral contract survives dispatch and reconstruction", async () => {
    const { services, through } = parent();
    const [runner] = await through([[done]]);
    await dispatched(services, {
        turn: {
            actsAs: "maintainer",
            accountPicked: true,
            startIn: "intentic",
            checkoutPaths: ["intentic"],
            runAs: "automation",
            extension: { id: "acme.automation", job: "nightly-audit" },
            runRole: "loop-iteration",
            origin: { automationId: "a1", provider: "webhook" },
            unattended: true,
            safeguardFallback: true,
            outsideWake: "outside:1",
            permissionMode: "plan",
            allowedTools: ["Read"],
            editorContext: { file: "intentic/README.md", startLine: 3, endLine: 4, selection: "hello" },
            sessionId: "session-1",
            resumeAt: "entry-1",
            resume: "flagged",
            memoryReruns: 1,
            unseenRuns: ["run-1"],
            postures: { limit: "wait", stopped: "retry" },
            due: { at: 10, latestAt: 20 },
            errand: "land-conflict",
            speaker: { kind: "sandbox", source: "automation" },
            actor: "automation",
            mentions: ["intentic/README.md"],
        },
    });
    const sent = runner?.received()[0];
    expect(sent).toMatchObject({
        actsAs: "maintainer",
        accountPicked: true,
        startIn: "intentic",
        checkoutPaths: ["intentic"],
        runAs: "automation",
        extension: { id: "acme.automation", job: "nightly-audit" },
        runRole: "loop-iteration",
        origin: { automationId: "a1", provider: "webhook" },
        unattended: true,
        safeguardFallback: true,
        outsideWake: "outside:1",
        permissionMode: "plan",
        allowedTools: ["Read"],
        editorContext: { file: "intentic/README.md", startLine: 3, endLine: 4, selection: "hello" },
        sessionId: "session-1",
        resumeAt: "entry-1",
        resume: "flagged",
        memoryReruns: 1,
        unseenRuns: ["run-1"],
        postures: { limit: "wait", stopped: "retry" },
        due: { at: 10, latestAt: 20 },
        errand: "land-conflict",
        speaker: { kind: "sandbox", source: "automation" },
        actor: "automation",
        mentions: ["intentic/README.md"],
    });
    expect(turnOf(sent!).turn).toMatchObject({
        agent: "claude",
        harness: "native",
        isolated: true,
        autoLand: false,
        permissionMode: "plan",
        allowedTools: ["Read"],
        outsideWake: "outside:1",
        resumeAt: "entry-1",
        resume: "flagged",
        editorContext: { file: "intentic/README.md", startLine: 3, endLine: 4, selection: "hello" },
    });
});

test("a runner that would drop a turn's policy is refused before anything runs", async () => {
    const { services, through } = parent({ said: { version: "1.483.0", image: "dev", capabilities: ["sync-keeps-work"] } });
    const [runner] = await through([[delta("never"), done]]);
    const frames = await dispatched(services, { turn: { permissionMode: "plan" } });
    expect(runner?.calls()).not.toContain("runTurn");
    expect(errors(frames)[0]).toStartWith(RUNNER_PREP_FAILED);
    expect(errors(frames)[0]).toContain("role, permissions or resume context");
    expect(work(frames)).toEqual([]);
});

test("a restricted chain rides with the turn and an older runner refuses to drop it", async () => {
    const principalChain = {
        kind: "limits" as const,
        limits: [{ who: "ann@example.com", credentials: { capabilities: [], secrets: [] }, aiAccounts: ["claude:work"], tools: { shell: false } }],
    };
    const current = parent();
    const [runner] = await current.through([[done]]);
    await dispatched({ ...current.services, principalChain: async () => principalChain });
    expect(runner?.received()[0]?.principalChain).toEqual(principalChain);

    const old = parent({ said: { version: "1.483.0", image: "dev", capabilities: ["sync-keeps-work"] } });
    const [oldRunner] = await old.through([[delta("never"), done]]);
    const frames = await dispatched({ ...old.services, principalChain: async () => principalChain });
    expect(oldRunner?.calls()).not.toContain("runTurn");
    expect(errors(frames)[0]).toContain("member, role or organisation limits");
});

// The composer names its mode on every message, and the one it opens in is what a build that reads none runs in.
test("an ordinary message still goes to a runner older than the turn's policy", async () => {
    const { services, through } = parent({ said: { version: "1.483.0", image: "dev", capabilities: ["sync-keeps-work"] } });
    const [runner] = await through([[delta("working"), done]]);
    const frames = await dispatched(services, { turn: { permissionMode: "bypassPermissions", speaker: { kind: "person", email: "ann@example.com" } } });
    expect(runner?.calls()).toContain("runTurn");
    expect(errors(frames)).toEqual([]);
    expect(work(frames)).toEqual(["working"]);
});

test("work a pull reports is said in the conversation before the turn runs", async () => {
    const { services, through } = parent();
    const rescue = { kind: "rescue" as const, repo: "intentic", sha: "b".repeat(40), base: "c".repeat(40), files: 194, ref: "refs/runner-rescue/c1/1795555026774", at: 1795555026774 };
    await through([[delta("working"), done], { pullLines: [{ kind: "line", text: "intentic: sent home", work: rescue }] }]);
    const frames = await dispatched(services);
    expect(noticesOf(frames)).toEqual([expect.stringContaining(`git -C intentic diff --binary ${"c".repeat(12)} ${"b".repeat(12)} | git -C intentic apply --3way`)]);
    expect(frames.findIndex((frame) => frame.kind === "agent_notice")).toBeLessThan(frames.findIndex((frame) => frame.kind === "delta"));
});

/* A RUNNER THAT RESTARTED UNDER A TURN (2026-12-09: seven subagents on omen lost three or four turns each, every one
   sent again by hand). The turn goes on there by itself, in its own session, at most twice; its branch comes home first. */
describe("a runner that restarted under a turn", () => {
    const CHILD: DispatchedChild = {
        note: { title: "You are a subagent", text: "brief" },
        resultSchema: { type: "object", properties: { verdict: { type: "string" } }, required: ["verdict"] },
        spawnDepth: 1,
    };
    const child = async () => CHILD;

    test("gets the turn again, in its session, after its branch came home", async () => {
        const { services, through } = parent();
        const [first, second] = await through([[{ kind: "session", sessionId: "s-1" }, delta("a"), delta("b"), done], { dieAfter: 2 }], [[delta("again"), done]]);
        const frames = await dispatched(services, { child });
        expect(work(frames)).toEqual(["a", "again"]);
        expect(errors(frames)).toEqual([]);
        expect(noticesOf(frames).some((text) => text.includes("restarted while this turn ran there"))).toBe(true);
        expect(frames.filter((frame) => frame.kind === "done")).toHaveLength(1);
        // The runner holds no record of the child, so its opening note, result schema and depth travel with the turn.
        expect(first?.received()[0]).toMatchObject({ childNote: CHILD.note, resultSchema: CHILD.resultSchema, spawnDepth: 1 });
        const [carried] = second?.received() ?? [];
        expect(carried?.prompt).toStartWith(RESUME_NOTES.restart);
        expect(carried?.prompt).toEndWith("\n\ndo the thing");
        expect(carried).toMatchObject({ sessionId: "s-1", resultSchema: CHILD.resultSchema, spawnDepth: 1 });
        // The session read its brief already.
        expect(carried?.childNote).toBeUndefined();
        // What the cut turn committed came home before the runner's copy was pulled level and the turn sent.
        expect(second?.calls().filter((call) => call.startsWith("sync:") || call === "runTurn").slice(0, 3)).toEqual(["sync:push", "sync:pull", "runTurn"]);
    });

    test("before the session said it opened, gets the conversation's session and its brief again", async () => {
        const { services, through } = parent();
        const [, second] = await through([[delta("a"), delta("b"), done], { dieAfter: 1 }], [[delta("again"), done]]);
        await dispatched(services, { child, sessionId: "s-0" });
        expect(second?.received()).toMatchObject([{ sessionId: "s-0", childNote: CHILD.note }]);
    });

    test("again and again gets it twice more, then the turn ends saying it was lost", async () => {
        const { services, through } = parent();
        const cut = (text: string) => [[delta(text), delta("never"), done], { dieAfter: 1 }] as const;
        const [, , , fourth] = await through(cut("a"), cut("b"), cut("c"), [[]]);
        const frames = await dispatched(services);
        expect(work(frames)).toEqual(["a", "b", "c"]);
        expect(errors(frames)).toEqual([expect.stringMatching(/no longer holds this turn/)]);
        expect(fourth?.received()).toEqual([]);
        expect(fourth?.calls()).toContain("sync:push");
        expect(frames.at(-1)).toEqual(done);
    });

    test("is not sent the turn where the owner turned that off, and its branch still comes back", async () => {
        const { services, through } = parent();
        const [, second] = await through([[delta("a"), delta("b"), done], { dieAfter: 1 }], [[delta("never"), done]]);
        const frames = await dispatched({ ...services, sandboxSettings: memorySettingsStore({ autoResumeOnRestart: false }) });
        expect(errors(frames)).toEqual([expect.stringMatching(/no longer holds this turn/)]);
        expect(second?.received()).toEqual([]);
        expect(second?.calls()).toContain("sync:push");
        expect(frames.at(-1)).toEqual(done);
    });

    test("is not sent a turn stopped while it was away", async () => {
        const { services, dial, through } = parent();
        const stop = new AbortController();
        const second = await runnerAt([delta("never"), done]);
        await through([
            [delta("a"), delta("b"), done],
            {
                dieAfter: 1,
                redial: () => {
                    stop.abort();
                    dial(second.client);
                },
            },
        ]);
        const frames = await dispatched(services, { signal: stop.signal });
        expect(work(frames)).toEqual(["a"]);
        expect(second.received()).toEqual([]);
        expect(frames.at(-1)).toEqual(done);
    });
});

test("a turn the link dropped before it reached the runner is sent again as it was", async () => {
    const { services, through } = parent();
    const [, second] = await through([[delta("never"), done], { dieAfter: 0 }], [[delta("ran"), done]]);
    const frames = await dispatched(services);
    expect(work(frames)).toEqual(["ran"]);
    expect(errors(frames)).toEqual([]);
    expect(second?.received().map((turn) => turn.prompt)).toEqual(["do the thing"]);
});

test("a turn the runner refuses ends on the runner's reason, and is not sent again as one the link dropped", async () => {
    const { services, through } = parent();
    const [runner] = await through([[delta("never"), done], { refuse: "an attachment resolves outside the workspace" }]);
    const frames = await dispatched(services);
    expect(errors(frames)).toEqual([expect.stringContaining("an attachment resolves outside the workspace")]);
    expect(runner?.received()).toHaveLength(1);
    expect(frames.at(-1)).toEqual(done);
});

// 2026-12-14: a turn sent to omen 90 s after its update was asked was cut by the restart.
describe("a turn sent to a runner whose update is under way", () => {
    // Runs once the dispatch says it is waiting, after it went back to waiting.
    const whileWaiting = (then: () => void) => (frame: AgentEvent) => {
        if (frame.kind === "agent_status" && frame.text?.includes("come back from its update") === true) {
            setImmediate(then);
        }
    };

    test("waits for it to come back, saying so, and then runs on the socket it came back on", async () => {
        const { services, dial, through } = parent();
        const [old] = await through([[delta("never"), done]]);
        const back = await runnerAt([delta("ran"), done]);
        const release = drainRunner("rog");
        const onFrame = whileWaiting(() => {
            dial(back.client);
            release();
        });
        expect(work(await dispatched(services, { onFrame }))).toEqual(["ran"]);
        expect(old?.calls()).toEqual([]);
    });

    test("ends at Stop without touching the runner", async () => {
        const { services, through } = parent();
        const [runner] = await through([[delta("never"), done]]);
        drainRunner("rog");
        const stop = new AbortController();
        const frames = await dispatched(services, { signal: stop.signal, onFrame: whileWaiting(() => stop.abort()) });
        expect(frames.at(-1)).toEqual(done);
        expect(runner?.calls()).toEqual([]);
    });
});

// 2026-11-24: Docker Desktop died on omen with ten turns on its runner while omen's own agent kept answering; each turn
// waited, read as running, until the agents that spawned them stopped them an hour and more later.
describe("a runner that drops and stays away", () => {
    // The runner's machine, whose own agent answers or not; `asked` counts the times it was.
    const onMachine = (services: DispatchServices, answering: boolean) => {
        const asked = { times: 0 };
        const placed: DispatchServices = {
            ...services,
            // SAFETY: the relay reads only the runner's id and host off the enrollment.
            runners: { list: async () => [{ id: "rog", card: "rog", host: "omen-pc" }] as never },
            hostHub: {
                state: (door: string) => {
                    asked.times += 1;
                    // SAFETY: the relay reads only `pinged` of a device's state.
                    return { pinged: answering && door === "omen-pc" ? { at: Date.now(), answer: { ok: true } } : undefined } as never;
                },
            },
            runnerDownAfterMs: 30,
        };
        return { asked, placed };
    };

    test("while its machine still answers is down there: the turn stops following it and says why", async () => {
        const { services, through } = parent();
        await through([ENDLESS, { dieAfter: 1 }]);
        const frames = await dispatched(onMachine(services, true).placed);
        expect(errors(frames)).toEqual([expect.stringContaining("while its machine still answers")]);
        expect(frames.at(-1)).toEqual(done);
    });

    test("while its machine is quiet too is asleep with it: the turn keeps waiting past the down line, until Stop", async () => {
        const { services, through } = parent();
        const stop = new AbortController();
        await through([ENDLESS, { dieAfter: 1 }]);
        const { asked, placed } = onMachine(services, false);
        const running = dispatched(placed, { signal: stop.signal });
        await waitFor(() => expect(asked.times).toBeGreaterThan(0), SETTLES);
        stop.abort();
        const frames = await running;
        expect(errors(frames)).toEqual([]);
        expect(frames.at(-1)).toEqual(done);
    });

    // 2026-12-08: with no machine to ask, or one that stopped answering too, a child placed on the runner read "running 1h
    // · 0 tool calls" to the parent waiting on it, for up to a day.
    test("says so on its child's record while it waits, then the turn gives up within the bound", async () => {
        const actors = memoryFleet().conversations;
        openSpawnedChild({ conversationId: "p1", conversations: actors, subagentsDir: undefined }, { id: "c1", description: "port it" });
        const { services, through } = parent();
        await through([ENDLESS, { dieAfter: 1 }]);
        const lost: RunnerLinkLost[] = [];
        const progress: string[] = [];
        const runnerLink = (conversationId: string, link: RunnerLinkLost | undefined): void => {
            noteRunnerLink(actors, conversationId, link);
            if (link !== undefined) {
                lost.push(link);
            }
        };
        // Read while the relay is held at the frame that says the link is lost: the bound cannot run out under a slow read.
        const onFrame = async (frame: AgentEvent): Promise<void> => {
            if (frame.kind === "agent_status" && frame.text?.startsWith("Lost the link") === true) {
                progress.push(...(await progressOf(actors, "p1", { jobs: [], children: ["c1"] })));
            }
        };
        const frames = await dispatched({ ...services, runnerLink, runnerGiveUpAfterMs: 100 }, { onFrame });
        expect(lost[0]).toMatchObject({ runner: "rog", givesUpAt: (lost[0]?.lostAt ?? 0) + 100 });
        expect(progress[0]).toContain("runner rog unreachable");
        expect(errors(frames)).toEqual([expect.stringContaining("never came back")]);
        expect(frames.at(-1)).toEqual(done);
        expect(actors.holdings(ROSTER).get("c1")?.runnerLink).toBeUndefined();
    });
});

test("a runner too old to pick a turn back up is said to be, rather than the turn quietly stopping", async () => {
    const turns = createRemoteTurns();
    const { services, through } = parent();
    await through([[delta("a"), delta("b"), done], { turns, dieAfter: 1, old: true }], [[], { turns, old: true }]);
    expect(errors(await dispatched(services))).toEqual([expect.stringMatching(/cannot pick a turn back up/)]);
});

test("Stop while the runner is out of reach ends the turn here and reaches the runner once it dials back in", async () => {
    const turns = createRemoteTurns();
    const { services, dial, leave, through } = parent();
    const stop = new AbortController();
    const second = await runnerAt(ENDLESS, { turns });
    const redial = () => {
        leave();
        stop.abort();
    };
    await through([ENDLESS, { turns, dieAfter: 1, redial }]);
    expect((await dispatched(services, { signal: stop.signal })).at(-1)).toEqual(done);
    expect(second.calls()).toEqual([]);
    dial(second.client);
    await waitFor(() => expect(second.calls()).toContain("interrupt"), SETTLES);
    await waitFor(() => expect(turns.held("c1").state).toBe("finished"), SETTLES);
});

test("a turn the runner still holds from before is collected ahead of the new one: its work shown once, its branch and files home first", async () => {
    const root = await tempDir();
    const turns = createRemoteTurns();
    // The earlier turn: its parent had acknowledged two frames before it lost track of it (a restart).
    void turns.start("c1", scriptedTurn([delta("old a"), delta("old b"), delta("old c"), { kind: "error", message: "interrupted" }, done]));
    await waitFor(() => expect(turns.held("c1").state).toBe("finished"), SETTLES);
    turns.ack("c1", 2);
    const report = `${ARTIFACTS_DIR}evidence/earlier-report.pdf`;
    const { services, through } = parent({ root });
    const [runner] = await through([[delta("new"), done], { turns, pictures: { [report]: "%PDF earlier" }, artifacts: [{ path: report, size: 12 }] }]);
    let filedBeforeLive: string | undefined;
    const frames = await dispatched(services, {
        onFrame: async (frame) => {
            if (frame.kind === "delta" && frame.text === "new") {
                filedBeforeLive = await readFile(join(root, report), "utf8");
            }
        },
    });
    expect(filedBeforeLive).toBe("%PDF earlier");
    expect(work(frames)).toEqual(["old c", "new"]);
    // The earlier turn's failure and end are not this turn's.
    expect(errors(frames)).toEqual([]);
    expect(frames.filter((frame) => frame.kind === "done")).toHaveLength(1);
    expect(frames.findIndex((frame) => frame.kind === "agent_notice")).toBeLessThan(frames.findIndex((frame) => frame.kind === "delta"));
    expect(runner?.calls().filter((call) => !call.startsWith("readArtifact:"))).toEqual([
        "heldTurn",
        "attachTurn:2",
        "sync:push",
        "listArtifacts",
        "listOutputs",
        "sync:pull",
        "runTurn",
        "sync:push",
        "listArtifacts",
        "listOutputs",
        "sync:push",
    ]);
});

/* WHAT THE RUNNER'S TURN SHOWED (a page, a screenshot, a file it Read) is on the runner; the chat reads it from here, so
   each frame naming one waits for its file to come home. bird-mdu4 and boat-pjdf on omen, 2026-11-23: every page drew as
   "could not be loaded" and every screenshot as "No longer available". */

const shotFrame = (id: string, ...paths: string[]): AgentEvent => ({
    kind: "tool_call_update",
    id,
    status: "completed",
    content: [{ type: "text", text: "took it" }, ...paths.map((path) => ({ type: "image" as const, path }))],
});
const pageFrame = (path: string): AgentEvent => ({ kind: "page", page: { id: "0123456789", title: "Mock-ups", path } });
const picturesIn = (frames: readonly AgentEvent[]): string[] =>
    frames.flatMap((frame) => (frame.kind === "tool_call_update" ? (frame.content ?? []).flatMap((entry) => (entry.type === "image" ? [entry.path] : [])) : []));

test("a page shown on the runner is filed here before its frame is relayed, and one it cannot fetch still relays", async () => {
    const root = await tempDir();
    const shown = `${PAGES_DIR}c1/0123456789.r0.html`;
    const lost = `${PAGES_DIR}c1/abcdefabcd.r0.html`;
    const { services, through } = parent({ root });
    await through([[pageFrame(shown), pageFrame(lost), done], { pages: { [shown]: "<p>both layouts</p>" } }]);
    const filed: string[] = [];
    await dispatched(services, {
        onFrame: async (frame) => {
            if (frame.kind === "page") {
                filed.push(await readFile(join(root, frame.page.path), "utf8").catch(() => "missing"));
            }
        },
    });
    expect(filed).toEqual(["<p>both layouts</p>", "missing"]);
});

test("a screenshot taken on the runner is filed here; one already here, or lost, keeps its card as it was", async () => {
    const root = await tempDir();
    const shot = `${ARTIFACTS_DIR}browser/page-1.png`;
    const attached = `${ARTIFACTS_DIR}attachments/a/image.png`;
    const lost = `${ARTIFACTS_DIR}browser/lost.png`;
    await mkdir(join(root, ARTIFACTS_DIR, "attachments/a"), { recursive: true });
    await writeFile(join(root, attached), "the person's picture");
    const { services, through } = parent({ root });
    await through([[shotFrame("t1", shot, attached), shotFrame("t2", lost), done], { pictures: { [shot]: "pixels of page 1", [attached]: "the person's picture" } }]);
    expect(picturesIn(await dispatched(services))).toEqual([shot, attached, lost]);
    expect(await readFile(join(root, shot), "utf8")).toBe("pixels of page 1");
    expect(await readdir(join(root, ARTIFACTS_DIR, "attachments/a"))).toEqual(["image.png"]);
});

test("a runner's shot whose name another picture here already holds is filed under the next free name, once, and its cards say so", async () => {
    const root = await tempDir();
    const shot = `${ARTIFACTS_DIR}browser/after.png`;
    const renamed = `${ARTIFACTS_DIR}browser/after-2.png`;
    await mkdir(join(root, ARTIFACTS_DIR, "browser"), { recursive: true });
    await writeFile(join(root, shot), "another conversation's after.png");
    const { services, through } = parent({ root });
    // The same shot shown twice: taken, then Read back.
    await through([[shotFrame("t1", shot), shotFrame("t2", shot), done], { pictures: { [shot]: "the runner's after.png" } }]);
    expect(picturesIn(await dispatched(services))).toEqual([renamed, renamed]);
    expect(await readFile(join(root, shot), "utf8")).toBe("another conversation's after.png");
    expect(await readFile(join(root, renamed), "utf8")).toBe("the runner's after.png");
});

// It names a path in the conversation's checkout there, and the mirror here has no file the checkout never committed.
test("a picture the turn Read from its checkout is filed under the runner's folder here; an older runner's stays as it was, and says nothing", async () => {
    const root = await tempDir();
    const inRepo = "docs/diagram.png";
    const { services, through } = parent({ root });
    const checkout = { [inRepo]: "the diagram, never committed" };
    await through([[shotFrame("t1", inRepo), done], { checkout }]);
    const filed = `${ARTIFACTS_DIR}runner/c1/${inRepo}`;
    expect(picturesIn(await dispatched(services))).toEqual([filed]);
    expect(await readFile(join(root, filed), "utf8")).toBe(checkout[inRepo]);
    await through([[shotFrame("t1", inRepo), done], { checkout, old: true }]);
    const frames = await dispatched(services);
    expect(picturesIn(frames)).toEqual([inRepo]);
    expect(noticesOf(frames)).toEqual([]);
});

/* WHAT ELSE THE TURN LEFT in the runner's artifacts folder (a PDF, a video, a trace) is swept home before its `done` is
   relayed, a file past one socket frame in pieces; only what stays behind for its size is said (2026-11-23). */

test("the turn's branch and the files it left are here before its done, a large one in pieces, an oversized one said", async () => {
    const root = await tempDir();
    const report = `${ARTIFACTS_DIR}evidence/report.pdf`;
    const take = `${ARTIFACTS_DIR}renders/take.mp4`;
    const huge = `${ARTIFACTS_DIR}renders/huge.bin`;
    const big = Buffer.alloc(9 * 1024 * 1024 + 17, 7);
    const { services, through } = parent({ root });
    const [runner] = await through([
        [delta("made them"), done],
        {
            pictures: { [report]: "%PDF the report", [take]: big },
            artifacts: [
                { path: report, size: 15 },
                { path: take, size: big.length },
                { path: huge, size: 600 * 1024 * 1024 },
            ],
        },
    ]);
    let atDone: { readonly report: string; readonly pushed: boolean } | undefined;
    const frames = await dispatched(services, {
        onFrame: async (frame) => {
            if (frame.kind === "done") {
                atDone = { report: await readFile(join(root, report), "utf8"), pushed: runner?.calls().includes("sync:push") === true };
            }
        },
    });
    expect(atDone).toEqual({ report: "%PDF the report", pushed: true });
    expect(sha256Of(await readFile(join(root, take)))).toBe(sha256Of(big));
    expect(await readdir(join(root, ARTIFACTS_DIR, "renders"))).toEqual(["take.mp4"]);
    expect(noticesOf(frames)).toEqual([expect.stringContaining(huge)]);
    // The take came in two pieces.
    expect(runner?.calls().filter((call) => call === `readArtifact:${take}`)).toHaveLength(2);
});

// Review, 2026-11-23: a file in pieces was filed however its pieces came, so one growing or rewritten between them was
// filed mixed. The assembled copy is checked against the size every piece reports and the digest the first carries.
test("a file that changes between its pieces is not filed, whether its size moved or only its bytes", async () => {
    const root = await tempDir();
    const grew = `${ARTIFACTS_DIR}renders/grew.mp4`;
    const rewritten = `${ARTIFACTS_DIR}renders/rewritten.mp4`;
    const first = Buffer.alloc(9 * 1024 * 1024, 1);
    const { services, through } = parent({ root });
    await through([
        [done],
        {
            pictures: { [grew]: first, [rewritten]: first },
            changedAfterFirst: { [grew]: Buffer.alloc(first.length + 5, 2), [rewritten]: Buffer.alloc(first.length, 3) },
            artifacts: [grew, rewritten].map((path) => ({ path, size: first.length })),
        },
    ]);
    await dispatched(services);
    // No part left behind either.
    expect(await readdir(join(root, ARTIFACTS_DIR, "renders"))).toEqual([]);
});

test("an ignored output and a renamed artifact come home with their mode and the links they actually filed", async () => {
    const [root, checkout] = [await tempDir(), await tempDir()];
    const artifact = `${ARTIFACTS_DIR}report.pdf`;
    await mkdir(join(root, ARTIFACTS_DIR), { recursive: true });
    await writeFile(join(root, artifact), "old");
    const { services, through } = parent({ root, checkout });
    await through([
        [delta(`Read ${artifact} and dist/report.pdf`), done],
        {
            artifacts: [{ path: artifact, size: 3, mode: 0o755 }],
            pictures: { [artifact]: "new" },
            outputs: [{ repo: "root", path: "dist/report.pdf", size: 3, mode: 0o755 }],
            checkout: { "dist/report.pdf": "new" },
        },
    ]);
    const frames = await dispatched(services);
    // The words go out as they were said; where the file is here is said once it has come.
    expect(work(frames)).toEqual([`Read ${artifact} and dist/report.pdf`]);
    expect(noticesOf(frames)).toEqual([expect.stringContaining(`${ARTIFACTS_DIR}report-2.pdf (it says ${artifact})`)]);
    expect(await readFile(join(root, artifact), "utf8")).toBe("old");
    expect(await readFile(join(root, `${ARTIFACTS_DIR}report-2.pdf`), "utf8")).toBe("new");
    expect((await stat(join(root, `${ARTIFACTS_DIR}report-2.pdf`))).mode & 0o777).toBe(0o755);
    expect(await readFile(join(checkout, "dist/report.pdf"), "utf8")).toBe("new");
    expect((await stat(join(checkout, "dist/report.pdf"))).mode & 0o777).toBe(0o755);
    await expect(stat(join(root, `${ARTIFACTS_DIR}runner/c1/outputs/dist/report.pdf`))).rejects.toThrow();
});

test("words naming a file of the turn's keep their place, and stay where the turn ends without its done", async () => {
    const root = await tempDir();
    const saved = `Saved ${ARTIFACTS_DIR}report.pdf. `;
    const { services, through } = parent({ root });
    await through([[delta(saved), delta("Now the summary."), done], {}]);
    expect(work(await dispatched(services))).toEqual([saved, "Now the summary."]);
    await through([[delta(saved), { kind: "error", message: "the model stopped" }], {}]);
    expect(work(await dispatched(services))).toEqual([saved]);
});

test("a carried turn goes on from where its session is, not from the cut its first send named", async () => {
    const { services, through } = parent();
    const [first, second] = await through([[{ kind: "session", sessionId: "s-1" }, delta("a"), done], { dieAfter: 2 }], [[delta("again"), done]]);
    await dispatched(services, { turn: { sessionId: "s-1", resumeAt: "entry-1" } });
    expect(first?.received()[0]?.resumeAt).toBe("entry-1");
    expect(second?.received()[0]).toMatchObject({ sessionId: "s-1" });
    expect(second?.received()[0]?.resumeAt).toBeUndefined();
});

// Review, 2026-11-23: the per-turn cap summed the sizes the runner listed, so a runner listing 0 bytes was never capped.
test("a sweep's per-turn cap counts the bytes that came, not the sizes the runner listed", async () => {
    const root = await tempDir();
    const one = `${ARTIFACTS_DIR}a.bin`;
    const two = `${ARTIFACTS_DIR}b.bin`;
    const { services, through } = parent({ root });
    await through([[], { pictures: { [one]: Buffer.alloc(600, 1), [two]: Buffer.alloc(600, 2) }, artifacts: [one, two].map((path) => ({ path, size: 0 })) }]);
    const notices = await sweepArtifactsHome({ hub: services.runnerHub, logger: services.logger, runnerId: "rog", workspaceRoot: root }, 1000, 1000);
    expect(await readdir(join(root, ARTIFACTS_DIR))).toEqual(["a.bin"]);
    expect(noticesOf(notices)).toEqual([expect.stringContaining(two)]);
});

/* A PAGE'S VIDEO AND AUDIO: its manifest names runner paths under the runner's key, so this sandbox would serve none of
   it. Each file is copied here and the manifest re-signed for the copies before the page is filed (2026-11-23). A take
   that could not be copied leaves the manifest: the copies are renumbered, and its reference names nothing, so the page
   shows it missing. */
test("a runner page's media is copied here and its manifest re-signed for the copies alone, so the page plays here", async () => {
    const [root, history] = [await tempDir(), await tempDir()];
    const shown = `${PAGES_DIR}c1/0123456789.r0.html`;
    const take = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(9 * 1024 * 1024, 1)]);
    const onRunner = (name: string, size: number): PageMediaFile => ({ path: `/work/renders/${name}`, type: "video/mp4", size, mtimeMs: 1 });
    const manifest = pageMediaScript({ files: [onRunner("lost.mp4", 10), onRunner("kept.mp4", take.length)], signature: "the-runner's" });
    const { services, through } = parent({ root, history });
    await through([
        [pageFrame(shown), done],
        { pages: { [shown]: `<video src="intentic-media:0"></video><video src="intentic-media:1"></video>${manifest}` }, media: { [shown]: [undefined, take] } },
    ]);
    await dispatched(services);
    const filed = await readFile(join(root, shown), "utf8");
    const media = (await verifiedPageMedia(pageMediaKeyPath(history), shown, filed)) ?? [];
    expect(media).toMatchObject([{ path: join(root, ARTIFACTS_DIR, "runner/c1/media/kept.mp4"), size: take.length }]);
    for (const copy of media) {
        expect(sha256Of(await readFile(copy.path))).toBe(sha256Of(take));
        // As the media route opens it: unchanged, inside the workspace, the format its name says.
        const opened = await openRecorded(copy, [root]);
        expect(opened).toHaveProperty("handle");
        if ("handle" in opened) {
            await opened.handle.close();
        }
    }
    expect(filed).toContain(`<video src="intentic-media-unavailable:0"></video><video src="intentic-media:0"></video>`);
    expect(filed).not.toContain("lost.mp4");
});

/* THE MIRROR'S DELIVERIES: the push at `done` and the backstop's push deliver the same tip, and the second must not reset
   a mirror that moved on since; but a tip older than the mirror is the runner's own rewind, applied like any other. */
describe("the branch a runner delivers", () => {
    const execGit = promisify(execFile);
    const gitIn = async (cwd: string, ...args: string[]): Promise<string> =>
        (await execGit("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd })).stdout.trim();

    // A parent whose repository holds the conversation's mirror checkout.
    const mirrored = async () => {
        const base = await tempDir();
        const main = join(base, "main");
        const checkout = join(base, "c1");
        await mkdir(main);
        await gitIn(main, "init", "-q");
        await gitIn(main, "commit", "-q", "--allow-empty", "-m", "a");
        await gitIn(main, "worktree", "add", "-q", "-b", "agent/c1", checkout);
        const commit = async (name: string): Promise<string> => {
            await writeFile(join(checkout, name), `${name}\n`);
            await gitIn(checkout, "add", ".");
            await gitIn(checkout, "commit", "-qm", name);
            return gitIn(checkout, "rev-parse", "HEAD");
        };
        const { services, through } = parent();
        return {
            services: { ...services, agentWorktrees: { mainDir: () => main, worktreeDir: () => checkout, settleSubmodules: async () => undefined } },
            through,
            main,
            checkout,
            commit,
            deliver: (tip: string) => gitIn(main, "update-ref", runnerIncomingRef("c1"), tip),
            head: () => gitIn(checkout, "rev-parse", "HEAD"),
        };
    };

    test("a second time leaves a mirror that moved on since as it is", async () => {
        const { services, through, main, checkout, commit, deliver, head } = await mirrored();
        const delivered = await commit("delivered.md");
        await gitIn(checkout, "reset", "-q", "--hard", "HEAD~1");
        const [runner] = await through([[done], { onPush: () => deliver(delivered) }]);
        let movedOn: string | undefined;
        await dispatched(services, {
            onFrame: async (frame) => {
                if (frame.kind === "done") {
                    // Applied at done; then moved on here (a catch-up) with an edit not yet committed.
                    expect(await head()).toBe(delivered);
                    movedOn = await commit("later.md");
                    await writeFile(join(checkout, "later.md"), "uncommitted\n");
                }
            },
        });
        expect(runner?.calls().filter((call) => call === "sync:push")).toHaveLength(2);
        expect(await head()).toBe(movedOn ?? "");
        expect(await readFile(join(checkout, "later.md"), "utf8")).toBe("uncommitted\n");
        await expect(gitIn(main, "rev-parse", "--verify", "--quiet", runnerIncomingRef("c1"))).rejects.toThrow();
    });

    // Review, 2026-11-23: an ancestor of the mirror's tip used to be skipped as already held, swallowing a `git reset --hard
    // HEAD~1` the agent made on the runner; the next pull then reset the runner back and the dropped commit was landed.
    test("at a tip older than the mirror's, the runner's own rewind, moves the mirror back to it", async () => {
        const { services, through, commit, deliver, head } = await mirrored();
        const kept = await commit("kept.md");
        await commit("dropped.md");
        await through([[done], { onPush: () => deliver(kept) }]);
        await dispatched(services);
        expect(await head()).toBe(kept);
    });

    // Review, 2026-11-23: the push at `done` queues behind the runner's other git work, so `done` waits for it only so long,
    // then goes on; the backstop push waits for that first one and delivers after it.
    test("on a push that hangs holds done only as long as its bound, and the backstop still delivers after it", async () => {
        const hung = Promise.withResolvers<void>();
        const { services, through } = parent();
        const [runner] = await through([[delta("a"), done], { onPush: () => hung.promise }]);
        const pushes = () => runner?.calls().filter((call) => call === "sync:push").length;
        let atDone: number | undefined;
        await dispatched(
            { ...services, doneDeliveryMs: 50 },
            {
                onFrame: (frame) => {
                    if (frame.kind === "done") {
                        atDone = pushes();
                        hung.resolve();
                    }
                },
            },
        );
        expect(atDone).toBe(1);
        expect(pushes()).toBe(2);
    });

    /* The runner measures its finished turn and never lands it; its `landed` frame is its word that the turn is over there.
       The parent lands on that word (turn-placement.ts), so it is passed on only once the last push is in the mirror. */
    const held: AgentEvent = { kind: "landed", landed: false, held: true };

    test("is said finished after everything else, once the last push has reached the mirror", async () => {
        const { services, through, checkout, commit, deliver, head } = await mirrored();
        const tip = await commit("work.md");
        await gitIn(checkout, "reset", "-q", "--hard", "HEAD~1");
        const [runner] = await through([[delta("a"), done, held], { onPush: () => deliver(tip) }]);
        let atLanded: { readonly pushes: number | undefined; readonly head: string } | undefined;
        const frames = await dispatched(services, {
            onFrame: async (frame) => {
                if (frame.kind === "landed") {
                    atLanded = { pushes: runner?.calls().filter((call) => call === "sync:push").length, head: await head() };
                }
            },
        });
        expect(frames.slice(-2)).toStrictEqual([done, held]);
        expect(atLanded).toEqual({ pushes: 2, head: tip });
    });

    test("is said finished though the socket died before that word was read, off the next one", async () => {
        const turns = createRemoteTurns();
        const { services, through } = parent();
        const script = [delta("a"), done, held];
        const [, second] = await through([script, { turns, dieAfter: 2 }], [script, { turns }]);
        const frames = await dispatched(services);
        expect(frames.slice(-2)).toStrictEqual([done, held]);
        expect(noticesOf(frames)).toEqual([]);
        expect(second?.calls()).toContain("attachTurn:2");
    });

    test("is not said finished when the last push failed, nor when the runner never said the turn was over", async () => {
        const { services, through } = parent();
        let pushes = 0;
        await through([
            [delta("a"), done, held],
            {
                onPush: async () => {
                    pushes += 1;
                    if (pushes > 1) {
                        throw new ORPCError("INTERNAL_SERVER_ERROR", { message: "the link dropped" });
                    }
                },
            },
        ]);
        expect((await dispatched(services)).at(-1)).toStrictEqual(done);
        expect(pushes).toBe(2);

        const still = parent();
        await still.through([[delta("a"), done]]);
        expect((await dispatched(still.services)).at(-1)).toStrictEqual(done);
    });

    test("is not said finished when what came could not be applied to the mirror", async () => {
        const { services, through, commit, deliver, checkout } = await mirrored();
        await commit("work.md");
        // A file's own object is no commit to move the mirror onto, so git refuses the reset.
        const blob = await gitIn(checkout, "rev-parse", "HEAD:work.md");
        await through([[done, held], { onPush: () => deliver(blob) }]);
        expect(await dispatched(services)).not.toContainEqual(held);
    });
});
