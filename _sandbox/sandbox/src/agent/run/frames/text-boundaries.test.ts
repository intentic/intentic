import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { withTextBoundaries } from "./text-boundaries.js";
import { toolCard } from "../../../runtimes/decorators/vendor-events.js";

// Every loop's prose blocks closed where the model moves on.
test("a block a loop left open is closed by the call that follows it, once, in its own thread only", async () => {
    const call = (id: string, parentToolUseId?: string): AgentEvent => toolCard({ id, name: "Bash", parentToolUseId });
    const child: AgentEvent = { kind: "delta", text: "In the child.", parentToolUseId: "task-1" };
    async function* frames(): AsyncGenerator<AgentEvent> {
        yield* [{ kind: "delta", text: "Looking." }, child, call("c1"), { kind: "delta", text: "Done." }, { kind: "text_end" }, call("c2"), call("c3", "task-1")] satisfies AgentEvent[];
    }
    expect(await Array.fromAsync(withTextBoundaries(frames()))).toEqual([
        { kind: "delta", text: "Looking." },
        child,
        { kind: "text_end" },
        call("c1"),
        { kind: "delta", text: "Done." },
        { kind: "text_end" },
        call("c2"),
        { kind: "text_end", parentToolUseId: "task-1" },
        call("c3", "task-1"),
    ]);
});
