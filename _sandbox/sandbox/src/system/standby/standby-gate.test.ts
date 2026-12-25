import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import { collect } from "../../harness/route-client.testing.js";
import type { ConversationTurn } from "../../seams/turn-starter.js";
import { streamAgent } from "../../agent/run/stream-agent.js";
import { holdStandby, standbyRefusal } from "./standby.js";

// A copy on standby starts no turn (standby.ts): every turn passes streamAgent's one gate, a person's send, a released
// queue item and a resumed turn alike, and is refused there before any service is touched (each one throws if reached).

const record = { v: 1 as const, since: Date.UTC(2026, 10, 11, 12), activeHost: { host: "z440", os: "linux", manager: "compose" as const, since: "x" } };

afterEach(() => holdStandby(undefined));

const turns: readonly ConversationTurn[] = [
    { prompt: "go", conversationId: "queued" },
    { prompt: "go", conversationId: "resumed", isolated: true },
    { prompt: "go", conversationId: "remote", placement: { kind: "runner", id: "paired-runner" } },
];

test.each(turns.map((turn) => [turn] as const))("a standby copy refuses the turn, naming the machine that runs the sandbox: %j", async (turn) => {
    holdStandby(record);
    const frames = await collect(streamAgent(unstubbed<Services>("services", {}), turn, undefined));
    expect(frames).toStrictEqual([{ kind: "error", code: "standby", message: standbyRefusal(record) }, { kind: "done" }]);
    expect(standbyRefusal(record)).toContain("This copy is on standby: z440 (linux) runs this sandbox");
});

