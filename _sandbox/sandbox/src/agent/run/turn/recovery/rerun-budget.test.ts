import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { PreviousRun } from "../../../../system/boot/restarts/restart-record.js";
import { anotherRerunEarned } from "./rerun-budget.js";

// 2026-11-17, the shinobi-society audit: two restarts twelve minutes apart cut the same working turns twice, and the
// second time they stood "its one re-run is already spent" until the owner typed Continue.

const worked: readonly TranscriptRow[] = [
    { role: "user", text: "wire the headtaker" },
    {
        role: "assistant",
        text: "Capturing each state.",
        tools: ["a", "b", "c"].map((id) => ({ id, name: "Bash", category: "execute" as const, status: "completed" as const })),
    },
];
const barely: readonly TranscriptRow[] = [
    { role: "user", text: "wire the headtaker" },
    { role: "assistant", text: "Looking.", tools: [{ id: "a", name: "Read", category: "read", status: "completed" }] },
];
const killed: PreviousRun = { ended: "killed", graceful: false };
const updated: PreviousRun = { ended: "stopped", graceful: true, intent: { at: "2026-11-17T00:00:00Z", by: "daemon", action: "update", reason: "update when quiet" } };
const repaired: PreviousRun = { ended: "exited", graceful: false, intent: { at: "2026-11-17T00:00:00Z", by: "keeper", action: "restart", reason: "unresponsive" } };
const asked: PreviousRun = { ended: "exited", graceful: false, intent: { at: "2026-11-17T00:00:00Z", by: "ic", action: "restart", reason: "ic restart" } };

type Asked = Parameters<typeof anotherRerunEarned>;
const memory = { summary: "a job grew", culprits: new Set<string>() };

test.each<[boolean, string, number, Asked[1], Asked[2], Asked[3]]>([
    [true, "made progress before an unannounced kill", 1, worked, {}, killed],
    [true, "did little before the sandbox restarted itself", 1, barely, {}, updated],
    [true, "left no rows before a restart somebody asked for", 1, undefined, {}, asked],
    [false, "died where it started under a kill", 1, barely, {}, killed],
    [false, "died where it started under a keeper's repair", 1, barely, {}, repaired],
    [false, "left nothing, on a boot that knows nothing of the last run", 1, undefined, {}, undefined],
    [true, "is still under the ceiling", 2, worked, {}, updated],
    [false, "is past the ceiling, however much it did", 3, worked, {}, updated],
    // The out-of-memory loop guard keeps its strict count.
    [false, "was cut by a restart memory caused", 1, worked, { memory }, updated],
])("earns another re-run (%p) where the last one %s", (earned, _, attempts, rows, resume, previous) => {
    expect(anotherRerunEarned({ attempts }, rows, resume, previous)).toBe(earned);
});
