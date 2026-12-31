import { WORKSPACE_ROOT } from "@intentic/constants";
import type { OpenCodeClient, OpenCodeEvent } from "@opencode/client";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { unstubbed } from "@intentic/testing";
import { realYield } from "@intentic/testing/bun";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import type { CommandGuard } from "../../guard/command-guard.js";
import { createTurnGate } from "../../guard/turn-gate.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";
import type { Approval } from "../../agent/person/person.js";
import { answerPermission, type PermissionAsk, permissionAskOf, type SessionJudge } from "./opencode-permissions.js";

// Who answers OpenCode 2's permission asks: a registered session's ask goes through the same rulebook pipeline every
// other runtime uses, an unregistered one gets the standing yes. The judge behind the gate is a stub: the channel is
// under test, not the model. How an ask reaches this from the server's stream is the service's (opencode.test.ts).

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

type ReplyInput = Parameters<OpenCodeClient["permission"]["reply"]>[0];

// A shell ask as OpenCode 2.6.7 publishes it (shape recorded off a real server): each simple command it parsed out of the
// line is a resource, and `save` is the rule an `always` would have filed. The line itself is only in the call.
const shellAsked = (id: string, sessionID: string, command: string, parsed: readonly string[] = [command]): OpenCodeEvent => ({
    id: `evt_${id}`,
    created: 1_791_493_689_599,
    type: "permission.asked",
    location: { directory: WORKSPACE_ROOT },
    data: {
        id,
        sessionID,
        action: "shell",
        resources: [...parsed],
        save: parsed.map((each) => `${each.split(" ").slice(0, 2).join(" ")} *`),
        source: { type: "tool", messageID: "msg_11d5850a20014MivT3Xm7tr4RD", id: "call_2" },
    },
});

const asked = (data: Partial<Extract<OpenCodeEvent, { type: "permission.asked" }>["data"]>): OpenCodeEvent => ({
    id: "evt_asked",
    created: 1_791_493_689_599,
    type: "permission.asked",
    data: { id: "per_1", sessionID: "ses_1", action: "shell", resources: [], ...data },
});

const askOf = (event: OpenCodeEvent): PermissionAsk => {
    const ask = permissionAskOf(event);
    if (ask === undefined) {
        throw new Error(`no ask in ${event.type}`);
    }
    return ask;
};

type Message = Awaited<ReturnType<OpenCodeClient["session"]["message"]["get"]>>;

// The message a call sits in while its ask waits, as OpenCode 2.6.7 answers for it.
const messageOf = (name: string, input: Record<string, string>): Message => ({
    id: "msg_11d5850a20014MivT3Xm7tr4RD",
    type: "assistant",
    agent: "build",
    model: { id: "m1", providerID: "p1" },
    time: { created: 1 },
    content: [{ type: "tool", id: "call_2", name, state: { status: "running", input, metadata: {} }, time: { created: 1 } }],
});

// The server's side of an answer: every reply, as OpenCode received it, and the message an ask's call is read from. With
// none, the message cannot be read.
const server = (message?: Message) => {
    const replies: ReplyInput[] = [];
    const client = unstubbed<OpenCodeClient>("client", {
        session: unstubbed<OpenCodeClient["session"]>("session", {
            message: {
                get: async () => {
                    if (message === undefined) {
                        throw new Error("no such message");
                    }
                    return message;
                },
            },
        }),
        permission: unstubbed<OpenCodeClient["permission"]>("permission", {
            reply: async (input) => {
                replies.push(input);
            },
        }),
    });
    return { client, replies };
};

interface RecordedJudge {
    readonly judge: SessionJudge;
    readonly frames: AgentEvent[];
    readonly holds: string[];
    // The first frame the consult pushed: a card, once a hold has parked.
    readonly carded: Promise<AgentEvent>;
}

// What a turn registers for its sessions: the gate its rulebook built, a sink for the frames the card raises, and a hold
// on its watchdog, recorded here so a test can see the clock held for exactly the consult.
const judgeOf = (gate: CommandGuard): RecordedJudge => {
    const frames: AgentEvent[] = [];
    const holds: string[] = [];
    const carded = Promise.withResolvers<AgentEvent>();
    return {
        frames,
        holds,
        carded: carded.promise,
        judge: {
            gate,
            push: (frame) => {
                frames.push(frame);
                carded.resolve(frame);
            },
            hold: () => {
                holds.push("held");
                return () => void holds.push("released");
            },
        },
    };
};

// What capabilitiesOf("grok", …) declares: a hold parks on a card like Codex's.
const gates: (() => void)[] = [];
const approvalGate = (judge: () => Promise<{ decision: "allow" | "ask" | "refuse"; sentence: string }>): CommandGuard => {
    const { gate, release } = createTurnGate({ cards, judge, rulebook: "approval", signal: new AbortController().signal });
    gates.push(release);
    return gate;
};
afterEach(() => {
    for (const release of gates.splice(0)) {
        release();
    }
});

// A gate the call must not reach: any consult names itself and fails the test.
const unconsulted = (enforcing: boolean): CommandGuard => unstubbed<CommandGuard>("gate", { enforcing });

// The command the metadata names (the first non-blank of command, cmd, script and input) is read before the resources.
test.each<[what: string, event: OpenCodeEvent, program: string | undefined]>([
    ["the command line it would run", shellAsked("per_1", "ses_1", "git push origin main --dry-run"), "git push origin main --dry-run"],
    ["the metadata's command", asked({ resources: ["make *"], metadata: { command: "   ", cmd: 42, script: "make deploy", input: "make test" } }), "make deploy"],
    ["every resource where there are several", asked({ action: "edit", resources: ["src/a.ts", "src/b.ts"] }), "src/a.ts src/b.ts"],
    ["nothing where there is none", asked({ resources: [" "] }), undefined],
])("an ask is read as %s", (_what, event, program) => {
    expect(permissionAskOf(event)?.program).toBe(program);
});

// 2026-12-31: the parsed commands were joined by spaces and judged as one, which merged one command's words into the next
// and lost the pipe that runs what another prints.
describe("the command an ask is judged by", () => {
    const judgedAs = async (message: Message | undefined, event: OpenCodeEvent) => {
        const programs: { readonly program: string; readonly cwd: string | undefined }[] = [];
        const gate = unstubbed<CommandGuard>("gate", {
            enforcing: true,
            // eslint-disable-next-line require-yield -- a consult that raises no card
            async *consult(program, _subject, where) {
                programs.push({ program, cwd: where?.cwd });
                return { allow: true };
            },
        });
        await answerPermission(server(message).client, judgeOf(gate).judge, askOf(event));
        return programs;
    };
    const PIPED = "echo 'rm -rf /history/x' | sh";
    const piped = shellAsked("per_30", "ses_1", PIPED, ["echo 'rm -rf /history/x'", "sh"]);

    test("is the whole line its call would run, in the folder the call names", async () => {
        expect(await judgedAs(messageOf("shell", { command: PIPED }), piped)).toEqual([{ program: PIPED, cwd: WORKSPACE_ROOT }]);
        expect(await judgedAs(messageOf("shell", { command: PIPED, workdir: "app" }), piped)).toEqual([{ program: PIPED, cwd: `${WORKSPACE_ROOT}/app` }]);
    });

    test("is what OpenCode parsed, a line each, where the call cannot be read or is a script's", async () => {
        const parsed = [{ program: "echo 'rm -rf /history/x'\nsh", cwd: WORKSPACE_ROOT }];

        expect(await judgedAs(undefined, piped)).toEqual(parsed);
        expect(await judgedAs(messageOf("execute", { code: "await tools.shell(…)" }), piped)).toEqual(parsed);
    });

    test("is what the turn's tool list is checked against, so a listed command vouches for nothing chained to it", async () => {
        const chained = "git log --oneline && git push origin main";
        const { client, replies } = server(messageOf("shell", { command: chained }));

        await answerPermission(client, { ...judgeOf(unconsulted(true)).judge, allowedTools: ["Bash(git log:*)"] }, askOf(shellAsked("per_31", "ses_1", chained, chained.split(" && "))));

        expect(replies).toMatchObject([{ decision: "reject", message: expect.stringContaining("is not on this turn's tool list") }]);
    });
});

// A session whose turn has settled, or a delegation nobody registered, is where it always was: the standing yes. Never
// `always`, which OpenCode 2 files as a rule for the whole project that every later ask there would skip.
test("an unregistered session keeps the standing yes, for this call only", async () => {
    const { client, replies } = server();

    await answerPermission(client, undefined, askOf(shellAsked("per_4", "ses_unknown", "git push --force origin main")));

    expect(replies).toEqual([{ sessionID: "ses_unknown", requestID: "per_4", decision: "once" }]);
});

// The rulebook reads commands: an edit's resources are paths, which it would judge as nonsense.
test("a gate that does not enforce, or an ask with nothing to judge, is answered yes without a consult or a hold", async () => {
    const { client, replies } = server();
    const lax = judgeOf(unconsulted(false));
    const strict = judgeOf(unconsulted(true));

    await answerPermission(client, lax.judge, askOf(shellAsked("per_5", "ses_lax", "git push --force origin main")));
    await answerPermission(client, strict.judge, askOf(asked({ id: "per_6", sessionID: "ses_strict", resources: [] })));
    await answerPermission(client, strict.judge, askOf(asked({ id: "per_11", sessionID: "ses_strict", action: "edit", resources: ["rm -rf /"] })));

    expect(replies).toEqual([
        { sessionID: "ses_lax", requestID: "per_5", decision: "once" },
        { sessionID: "ses_strict", requestID: "per_6", decision: "once" },
        { sessionID: "ses_strict", requestID: "per_11", decision: "once" },
    ]);
    expect(lax.holds).toEqual([]);
    expect(strict.holds).toEqual([]);
});

// A turn's tool list reaches OpenCode as session rules, which can allow the shell only whole; the command each call runs
// is checked against the list's shell entries here, before the rulebook is asked anything.
test("a command off the turn's tool list is refused with the list's words, before the rulebook is consulted", async () => {
    const { client, replies } = server();
    const listed = { ...judgeOf(unconsulted(false)).judge, allowedTools: ["Read", "Bash(git log:*)"] };

    await answerPermission(client, listed, askOf(shellAsked("per_20", "ses_listed", "git log --oneline")));
    await answerPermission(client, { ...listed, gate: unconsulted(true) }, askOf(shellAsked("per_21", "ses_listed", "git push origin main")));
    await answerPermission(client, { ...listed, gate: unconsulted(true) }, askOf(asked({ id: "per_22", sessionID: "ses_listed", resources: [] })));

    expect(replies).toEqual([
        { sessionID: "ses_listed", requestID: "per_20", decision: "once" },
        {
            sessionID: "ses_listed",
            requestID: "per_21",
            decision: "reject",
            message: expect.stringContaining("is not on this turn's tool list (Read, Bash(git log:*))"),
        },
        // A shell ask with no command to read cannot be checked against the list, so it is refused too.
        { sessionID: "ses_listed", requestID: "per_22", decision: "reject", message: expect.stringContaining("is not on this turn's tool list") },
    ]);
});

// The asks as OpenCode 2.6.7 raises them (recorded off a real server): a file by its path from the session's folder, a
// search by its pattern, with the folder it is pointed at in the metadata.
describe("a role kept to some folders", () => {
    const notes = { role: { scope: { cwd: "/w", start: "/w/notes", fence: ["notes"], sandbox: true } } };
    const at = "/w/notes";
    test.each<[what: string, ask: Parameters<typeof asked>[0], directory: string | undefined, allowed: boolean]>([
        ["a file inside", { action: "read", resources: ["a.md"] }, at, true],
        ["an edit inside", { action: "edit", resources: ["a.md"] }, at, true],
        ["a search of the folder", { action: "grep", resources: ["x"], metadata: { root: "." } }, at, true],
        ["a glob of the folder", { action: "glob", resources: ["**/*.md"], metadata: { root: "." } }, at, true],
        ["a glob named from the root", { action: "glob", resources: ["notes/**"], metadata: { root: "." } }, "/w", true],
        // Read back after the stream reopened, an ask carries no folder: the one the turn starts in stands in.
        ["an ask that names no folder", { action: "read", resources: ["a.md"] }, undefined, true],
        ["a file outside", { action: "read", resources: ["../finance/pay.md"] }, at, false],
        ["another conversation's checkout", { action: "read", resources: ["/history/worktrees/c2/notes/a.md"] }, at, false],
        ["what this session's terminal printed", { action: "read", resources: ["/history/logs/raw-output/agent-ses_1-%1.log"] }, at, true],
        ["what another's printed", { action: "read", resources: ["/history/logs/raw-output/agent-ses_2-%1.log"] }, at, false],
        ["an edit outside", { action: "edit", resources: ["../finance/pay.md"] }, at, false],
        ["a search pointed outside", { action: "grep", resources: ["x"], metadata: { root: ".", path: "../finance" } }, at, false],
        ["a search of everything", { action: "grep", resources: ["x"], metadata: { root: "." } }, "/w", false],
        ["a glob pointed outside", { action: "glob", resources: ["*"], metadata: { root: "../finance", path: "../finance" } }, at, false],
        ["a glob naming an outside folder", { action: "glob", resources: ["finance/**"], metadata: { root: "." } }, "/w", false],
        // ripgrep anchors a leading slash at the folder it searches.
        ["the same with a leading slash", { action: "glob", resources: ["/finance/**"], metadata: { root: "." } }, "/w", false],
    ])("%s", async (_what, data, directory, allowed) => {
        const { client, replies } = server();
        const event = asked(data);

        await answerPermission(client, { ...judgeOf(unconsulted(true)).judge, ...notes }, askOf(directory === undefined ? event : { ...event, location: { directory } }));

        expect(replies).toEqual([
            allowed
                ? { sessionID: "ses_1", requestID: "per_1", decision: "once" }
                : { sessionID: "ses_1", requestID: "per_1", decision: "reject", message: expect.stringContaining("This role works inside notes") },
        ]);
    });

    test("puts no card in front of a person for a search in `default` mode", async () => {
        const { client, replies } = server();
        const approve = async (): Promise<Approval> => ({ allow: false, reason: "asked about a search" });
        for (const action of ["grep", "glob"]) {
            await answerPermission(client, { ...judgeOf(unconsulted(true)).judge, ...notes, approve }, askOf(asked({ id: action, action, resources: ["a.md"] })));
        }

        expect(replies.map((reply) => reply.decision)).toEqual(["once", "once"]);
    });
});

// The reason is what OpenCode hands the model as the call's failure; a reply with one keeps the session going.
test("a registered session's command is judged by the policy, and a refusal goes back with its reason", async () => {
    const { client, replies } = server();
    const { judge, holds, frames } = judgeOf(approvalGate(async () => ({ decision: "refuse", sentence: "Discards commits the remote has." })));

    await answerPermission(client, judge, askOf(shellAsked("per_2", "ses_gated", "git push --force origin main")));

    expect(replies).toEqual([
        {
            sessionID: "ses_gated",
            requestID: "per_2",
            decision: "reject",
            message: "Discards commits the remote has. Refused by your owner's safety policy.",
        },
    ]);
    expect(holds).toEqual(["held", "released"]);
    expect(frames).toEqual([]);
});

// The whole reason this runtime was refuse-only: a card waits on a person far past the two-minute silence limit. The
// turn's clock is held from the ask until the answer, the card reaches the turn's stream through its judge, and the
// person's answer goes back to OpenCode.
test("a hold parks on a card: the turn's clock is held until the person answers, and their yes lets the call run once", async () => {
    const { client, replies } = server();
    const { judge, frames, holds, carded } = judgeOf(
        approvalGate(async () => ({ decision: "ask", sentence: "Pushes straight to the shared main branch." })),
    );

    const answering = answerPermission(client, judge, askOf(shellAsked("per_7", "ses_card", "git push --force origin main")));
    const card = await carded;
    await realYield();

    // Parked: the card is out, the clock held, and OpenCode not yet answered.
    expect(frames).toMatchObject([
        { kind: "permission", toolName: "Bash", displayName: "Run command", program: { text: "git push --force origin main" } },
    ]);
    expect(holds).toEqual(["held"]);
    expect(replies).toEqual([]);

    if (card.kind !== "permission") {
        throw new Error(`a ${card.kind} frame came first, not the card`);
    }
    expect(cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" })).toBe("settled");
    await answering;

    expect(frames.map((frame) => frame.kind)).toEqual(["permission", "resolved"]);
    expect(holds).toEqual(["held", "released"]);
    expect(replies).toEqual([{ sessionID: "ses_card", requestID: "per_7", decision: "once" }]);
});

// A person's no with words goes back as the model's feedback: the turn carries on told why, as a Claude turn's does.
test("a person's no goes back to OpenCode with their words", async () => {
    const { client, replies } = server();
    const { judge, holds, carded } = judgeOf(approvalGate(async () => ({ decision: "ask", sentence: "Pushes straight to the shared main branch." })));

    const answering = answerPermission(client, judge, askOf(shellAsked("per_8", "ses_no", "git push --force origin main")));
    const card = await carded;
    if (card.kind !== "permission") {
        throw new Error(`a ${card.kind} frame came first, not the card`);
    }
    expect(cards.resolve({ kind: "permission", requestId: card.requestId, decision: "deny", feedback: "Open a pull request instead." })).toBe(
        "settled",
    );
    await answering;

    expect(replies).toEqual([{ sessionID: "ses_no", requestID: "per_8", decision: "reject", message: expect.stringContaining("Their note: Open a pull request instead.") }]);
    expect(holds).toEqual(["held", "released"]);
});

// An ask left unanswered stalls the turn until its watchdog kills it; a consult with no verdict refuses instead.
test("a consult that fails is answered as a refusal rather than left unanswered", async () => {
    const { client, replies } = server();
    const broken = unstubbed<CommandGuard>("gate", {
        enforcing: true,
        // Fails before it has anything to say.
        consult: () => {
            throw new Error("the card store is gone");
        },
    });
    const { judge, holds } = judgeOf(broken);

    await answerPermission(client, judge, askOf(shellAsked("per_9", "ses_broken", "git push origin main")));

    expect(replies).toEqual([
        {
            sessionID: "ses_broken",
            requestID: "per_9",
            decision: "reject",
            message: "This could not be checked against your owner's safety policy, so it was refused.",
        },
    ]);
    expect(holds).toEqual(["held", "released"]);
});

test("the directory an ask runs in is the one its metadata names, read against the session's, else the session's", () => {
    const at = (metadata: Readonly<Record<string, string>>, directory?: string): string | undefined => {
        const event = asked({ resources: ["pnpm add zod"], metadata });
        return permissionAskOf(directory === undefined ? event : { ...event, location: { directory } })?.cwd;
    };
    expect(at({ workdir: "video" }, WORKSPACE_ROOT)).toBe(`${WORKSPACE_ROOT}/video`);
    expect(at({ cwd: "/elsewhere" }, WORKSPACE_ROOT)).toBe("/elsewhere");
    expect(at({}, WORKSPACE_ROOT)).toBe(WORKSPACE_ROOT);
    expect(at({})).toBeUndefined();
});

// A turn in `default` mode: what the rulebook let through quietly still goes to a person on a per-tool card, as the
// Claude loop's default mode asks; what the rulebook already put in front of a person is not asked twice.
describe("a default-mode turn", () => {
    const approving = (verdict: Approval) => {
        const approved: PermissionAsk[] = [];
        const approve = async (ask: PermissionAsk) => {
            approved.push(ask);
            return verdict;
        };
        return { approved, approve };
    };

    test("puts an edit the rulebook does not read, and a command it let through, on a per-tool card", async () => {
        const { client, replies } = server();
        const { judge } = judgeOf(approvalGate(async () => ({ decision: "allow", sentence: "Builds the project." })));
        const { approved, approve } = approving({ allow: false, reason: "Not that file." });

        await answerPermission(client, { ...judge, approve }, askOf(asked({ id: "per_20", sessionID: "ses_d", action: "edit", resources: ["src/a.ts"] })));
        await answerPermission(client, { ...judge, approve: approving({ allow: true, always: false }).approve }, askOf(shellAsked("per_21", "ses_d", "pnpm build")));

        expect(approved.map((ask) => [ask.kind, ask.resources])).toEqual([["edit", ["src/a.ts"]]]);
        expect(replies).toEqual([
            { sessionID: "ses_d", requestID: "per_20", decision: "reject", message: "Not that file." },
            { sessionID: "ses_d", requestID: "per_21", decision: "once" },
        ]);
    });

    test("does not ask again about a command its rulebook already held for a person", async () => {
        const { client, replies } = server();
        const { judge, carded } = judgeOf(approvalGate(async () => ({ decision: "ask", sentence: "Pushes straight to the shared main branch." })));
        const { approved, approve } = approving({ allow: false, reason: "asked twice" });

        const answering = answerPermission(client, { ...judge, approve }, askOf(shellAsked("per_22", "ses_d", "git push --force origin main")));
        const card = await carded;
        if (card.kind !== "permission") {
            throw new Error(`a ${card.kind} frame came first, not the card`);
        }
        cards.resolve({ kind: "permission", requestId: card.requestId, decision: "once" });
        await answering;

        expect(approved).toEqual([]);
        expect(replies).toEqual([{ sessionID: "ses_d", requestID: "per_22", decision: "once" }]);
    });
});
