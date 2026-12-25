import { syncHookOutput } from "../../run/harness/harness-hooks.testing.js";
import type { HeldChild } from "../child-held.js";
import { heldChildrenHooks } from "../held-children-close.js";

// A Stop hook that spoke at every Stop would keep the turn from ever ending.
test("subagents' work still held as the turn stops is said once per turn, and nothing where none is", async () => {
    const said = async (held: () => readonly HeldChild[]): Promise<readonly boolean[]> => {
        const hook = heldChildrenHooks(held).Stop?.[0]?.hooks[0];
        const stop = async (): Promise<boolean> => {
            const input = { hook_event_name: "Stop", session_id: "s1", transcript_path: "s1.jsonl", cwd: ".", stop_hook_active: false } as const;
            return syncHookOutput((await hook?.(input, "t", { signal: new AbortController().signal })) ?? {}).hookSpecificOutput !== undefined;
        };
        return [await stop(), await stop()];
    };
    expect(await said(() => [{ id: "sub-b", title: "Follow-up B" }])).toEqual([true, false]);
    expect(await said(() => [])).toEqual([false, false]);
});
