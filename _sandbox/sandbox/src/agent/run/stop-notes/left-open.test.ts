import type { StopHookInput } from "@anthropic-ai/claude-agent-sdk";
import { syncHookOutput } from "../harness/harness-hooks.testing.js";
import { leftOpenHooks, leftOpenLabels, leftOpenNote } from "./left-open.js";

// The one Stop-time ask about work a closing message leaves open: said once, off the message the SDK hands the Stop, and
// only where a section's label leaves work open.

// Drives the hook the way the SDK does, one Stop after another, each with the message the turn closed on.
const armed = () => {
    const hooks = leftOpenHooks();
    return async (last_assistant_message?: string): Promise<string | undefined> => {
        const input: StopHookInput = { hook_event_name: "Stop", session_id: "s1", transcript_path: "", cwd: "", stop_hook_active: false };
        if (last_assistant_message !== undefined) {
            input.last_assistant_message = last_assistant_message;
        }
        const result = await hooks.Stop[0]!.hooks[0]!(input, "t", { signal: new AbortController().signal });
        const said = syncHookOutput(result).hookSpecificOutput;
        return said !== undefined && "additionalContext" in said ? said.additionalContext : undefined;
    };
};

// avenue-p5mz's closing message, 2026-12-15, cut to its shape.
const AVENUE = [
    "I reviewed bagel-nt5v's landed commit and fixed what the reviewers found.",
    "",
    "## Bagel's open items",
    "- **Spend counted twice after a parent restart:** what was booked for a cut turn is now saved to disk.",
    "",
    "## Still open",
    "- Held turns can still miscount the marker for dropped output. It predates bagel's commit.",
    "- Plain `bun test` gives each test 5 seconds instead of the documented 20.",
    "",
    "Decisions I made for you:",
    "- Left the held-turn marker as it is, because fixing it changes an event schema shared with transcripts and the editor.",
].join("\n");

describe("leftOpenHooks", () => {
    it("names the section that leaves work open, says what holds an item open, and says it once", async () => {
        const stop = armed();
        const note = await stop(AVENUE);
        expect(note).toBe(leftOpenNote(["Still open"]));
        expect(note).toContain('leaves work open ("Still open")');
        expect(note).toContain("predates your change, sits in another package or needs a shared schema");
        expect(note).toContain("a destructive or outward-facing step");
        // The second Stop is the agent's answer, whatever it did with the list; asking again would be the loop.
        expect(await stop(AVENUE)).toBeUndefined();
    });

    it("says nothing for a closing message that leaves nothing open, and keeps its once for one that does", async () => {
        const stop = armed();
        expect(await stop("Done: the fix is in and its 12 tests pass.\n\n**Not verified:** the Windows build.")).toBeUndefined();
        expect(await stop(undefined)).toBeUndefined();
        expect(await stop("**Not fixed:** the editor's copy of the same check.")).toBe(leftOpenNote(["Not fixed"]));
    });
});

describe("leftOpenLabels", () => {
    it("reads the labels as headings, bold leads and list leads write them", () => {
        const message = [
            "## What's left (not done)",
            "**Found but not fixed: plain `bun test` gets 5 s per test, not 20 s.** That belongs to `_tools/testing`.",
            "- **Left for you:** `_extensions/network/README.md` still describes the v2 tabs.",
            "Still open, as the hook says: the packages that depend on this change weren't typechecked.",
            "1. **Follow-ups:** prune old generations.",
            "**Not done, worth doing next**",
        ].join("\n");
        expect(leftOpenLabels(message)).toEqual(["What's left", "Found but not fixed", "Left for you", "Still open", "Follow-ups", "Not done"]);
    });

    it("leaves a label mid-sentence, a verification gap and the decisions list alone", () => {
        const message = [
            "The refused run is still open on the runner, so every re-run attempt is turned down.",
            "**Not verified:** the live case.",
            "Decisions I made for you:",
            "- Left the 2 failing live-view tests alone: they fail the same way without my change.",
            "Notably, nothing is deferred.",
        ].join("\n");
        expect(leftOpenLabels(message)).toEqual([]);
    });

    it("names each label once, and the note names at most three", () => {
        const labels = leftOpenLabels("**Still open:** a\n\n## Still open\nb\n**Not fixed:** c\n**Left as is:** d\n**Out of scope:** e");
        expect(labels).toEqual(["Still open", "Not fixed", "Left as is", "Out of scope"]);
        expect(leftOpenNote(labels)).toContain('("Still open", "Not fixed", "Left as is")');
    });
});
