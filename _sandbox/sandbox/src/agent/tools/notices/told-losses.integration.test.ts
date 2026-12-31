import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import type { LimitMeeting } from "../../../system/resources/limits/limit-watch.js";
import { openJobNow } from "../jobs/background-jobs.testing.js";
import { tellProcessLimit } from "./process-limit.js";
import { tellLostTerminals } from "./terminals-lost.js";

// What a conversation reads in its live turn, and the owner in Activity, when the limit on processes is met and when a
// terminal server died.

const actors = memoryFleet().conversations;
const ROOT = mkdtempSync(join(tmpdir(), "told-losses-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

const listening = () => {
    const steered: { conversationId: string; text: string }[] = [];
    const activity: { type: string; conversationId?: string | undefined; content?: string | undefined; extra?: unknown }[] = [];
    const deps = {
        conversations: {
            holdings: actors.holdings,
            send: actors.send,
            steer: (conversationId: string, text: string) => {
                steered.push({ conversationId, text });
                return true;
            },
        },
        activity: { append: async (event: (typeof activity)[number]) => void activity.push(event) },
        logger: { warn: () => undefined },
    };
    return { deps, steered, activity };
};

const meeting = (over: Partial<LimitMeeting> = {}): LimitMeeting => ({
    part: "agents",
    running: 12_288,
    allowed: 12_288,
    holder: undefined,
    ...over,
});

test("the conversation whose command holds the most hears which command, and how to end it; the owner reads the same", async () => {
    const job = openJobNow(
        { conversationId: "conv-loop", profile: {}, conversations: actors, tmp: ROOT },
        { command: "./spawn-all", session: "agent-conv-loop", description: "spawn" },
    );
    writeFileSync(join(job.dir, "said"), "while :; do sleep 60 & done\n");
    const { deps, steered, activity } = listening();
    await tellProcessLimit(
        deps,
        meeting({ holder: { owner: "conv-loop", ofOwner: 11_950, ofCommand: 11_900, jobId: job.id, runDir: job.dir, argv: "bash cmd" } }),
    );
    const said =
        "Agents' commands in this sandbox reached their limit of 12,288 processes and threads, so starting another was refused. " +
        `This conversation runs 11,950 of them, 11,900 in background job ${job.id}, \`while :; do sleep 60 & done\`. No agent's command starts more until some end. ` +
        `The \`stop\` tool (target "${job.id}") ends it.`;
    expect(steered).toEqual([{ conversationId: "conv-loop", text: said }]);
    expect(activity).toEqual([
        {
            direction: "system",
            type: "processes.limited",
            conversationId: "conv-loop",
            content: said,
            extra: { part: "agents", running: 12_288, allowed: 12_288 },
        },
    ] as never);
});

test("a command that is no job, and one nobody's conversation started, are told in what is known of them", async () => {
    const { deps, steered, activity } = listening();
    await tellProcessLimit(
        deps,
        meeting({ holder: { owner: "conv-a", ofOwner: 9_000, ofCommand: 8_000, jobId: undefined, runDir: "/nowhere", argv: "node spawn.js" } }),
    );
    expect(steered[0]?.text).toContain("8,000 in `node spawn.js`");
    expect(steered[0]?.text).toContain("End it if it should not run that many.");
    await tellProcessLimit(
        deps,
        meeting({ holder: { owner: "daemon", ofOwner: 9_000, ofCommand: 9_000, jobId: undefined, runDir: undefined, argv: "watchman" } }),
    );
    await tellProcessLimit(deps, meeting({ part: "engine", allowed: 100 }));
    expect(steered).toHaveLength(1);
    expect(activity.slice(1).map(({ conversationId, content }) => [conversationId, content])).toEqual([
        [undefined, expect.stringContaining("No conversation is known to have started most of them, 9,000 in `watchman`")],
        [undefined, "The containers started in this sandbox reached their limit of 100 processes and threads, so starting another was refused."],
    ]);
});

test("a server's lost sessions are told to each conversation and to the owner by what they were, finished ones to nobody", () => {
    const { deps, steered, activity } = listening();
    tellLostTerminals(deps, "agents", [
        { name: "agent-a", owner: "conv-a", running: true },
        { name: "dev", owner: "conv-a", running: true },
        { name: "agent-b", owner: "conv-b", running: true },
        { name: "agent-c", owner: "conv-c", running: false },
    ]);
    expect(steered.map(({ conversationId }) => conversationId)).toEqual(["conv-a", "conv-b"]);
    expect(steered[0]?.text).toContain(", tmux session dev included. ");
    expect(steered[1]?.text).toBe(
        "The terminal server this conversation's commands run on stopped, and every command still running on it ended with it. The server has been started again; what had not finished has to be run again.",
    );
    tellLostTerminals(deps, "owner", [
        { name: "web-3fa", owner: undefined, running: true },
        { name: "panel-site", owner: undefined, running: true },
        { name: "mine", owner: undefined, running: true },
    ]);
    expect(steered).toHaveLength(2);
    expect(activity.map(({ type, conversationId }) => [type, conversationId])).toEqual([
        ["terminals.lost", "conv-a"],
        ["terminals.lost", "conv-b"],
        ["terminals.lost", undefined],
    ]);
    expect(activity[2]?.content).toBe(
        "The terminal server stopped, and what ran on it ended with it: terminal 3fa, dev server site and terminal mine. The server has been started again.",
    );
});
