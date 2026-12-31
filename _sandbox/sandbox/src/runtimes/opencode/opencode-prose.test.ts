import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnCapture } from "../decorators/vendor-events.js";
import { openCodeProse } from "./opencode-prose.js";

// What a turn's text and reasoning come to as frames, and what an answer that broke off takes back.

const block = (assistantMessageID: string, ordinal = 0) => ({ assistantMessageID, ordinal });

const frames = (say: (prose: ReturnType<typeof openCodeProse>) => Iterable<AgentEvent>[], { holdText = false, takesBack = true, capture = {} as TurnCapture } = {}): AgentEvent[] =>
    say(openCodeProse(capture, holdText, takesBack)).flatMap((each) => [...each]);

test("a block sends what its end holds beyond its deltas, and ends", () => {
    expect(frames((prose) => [prose.said("delta", block("m1"), "Hel"), prose.ended("delta", block("m1"), "Hello")])).toEqual([{ kind: "delta", text: "Hel" }, { kind: "delta", text: "lo" }, { kind: "text_end" }]);
});

test("an answer that broke off takes back what it said since its last call that ran", () => {
    const broken = (prose: ReturnType<typeof openCodeProse>): Iterable<AgentEvent>[] => {
        const before = [...prose.said("delta", block("m1"), "Looking. ")];
        prose.called();
        return [before, prose.said("thinking", block("m1", 1), "Hm"), prose.said("delta", block("m1", 2), "Found "), prose.ended("delta", block("m1", 2), "Found it"), prose.again("m1"), prose.again("m1")];
    };
    expect(frames(broken).filter(({ kind }) => kind === "unsaid")).toEqual([{ kind: "unsaid", text: 8, thinking: 2 }]);
    // A turn no later daemon goes on with reads as it always did.
    expect(frames(broken, { takesBack: false }).filter(({ kind }) => kind === "unsaid")).toEqual([]);
});

test("one asked for again before it said anything takes nothing back, whatever the message before it said", () => {
    expect(frames((prose) => [prose.said("delta", block("m1"), "Done."), prose.again("m2")])).toEqual([{ kind: "delta", text: "Done." }]);
});

test("a plan being written is taken back in the capture, where its text went", () => {
    const capture: TurnCapture = {};
    expect(frames((prose) => [prose.said("delta", block("m1"), "First. "), prose.said("delta", block("m2"), "Then"), prose.again("m2"), prose.said("delta", block("m3"), "Then this.")], { holdText: true, capture })).toEqual([]);
    expect(capture.planText).toBe("First. Then this.");
});
