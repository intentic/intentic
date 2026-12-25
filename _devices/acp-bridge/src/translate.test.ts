import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { AttachFrame } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { createTranslator, editorPath } from "./translate.js";

// The editor's cwd as the platform the bridge runs on spells one, the paths it is handed joined onto it the same way.
const WINDOWS = process.platform === "win32";
const CWD = WINDOWS ? "C:\\Users\\me\\projects\\mirror" : "/home/me/projects/mirror";
const CWD_URL = WINDOWS ? "file:///C:/Users/me/projects/mirror" : "file:///home/me/projects/mirror";
const APP = join(CWD, "src", "app.ts");

const patch = (change: Extract<AttachFrame, { kind: "patch" }>["patch"]): AttachFrame => ({ kind: "patch", seq: 1, patch: change });

const EDIT: TranscriptTool = {
    id: "t1",
    name: "Edit",
    category: "edit",
    status: "in_progress",
    target: "src/app.ts",
    locations: [{ path: "src/app.ts", line: 3 }],
    content: [{ type: "diff", path: "src/app.ts", oldText: "a", newText: "b" }],
};

test("editorPath joins workspace-relative paths onto the session cwd and strips sandbox-absolute /work", () => {
    expect(editorPath("src/app.ts", CWD)).toBe(APP);
    expect(editorPath("/work/src/app.ts", CWD)).toBe(APP);
    expect(editorPath("/work", CWD)).toBe(CWD);
    expect(editorPath("/tmp/out.txt", CWD)).toBe("/tmp/out.txt");
});

test("a tool card's first sighting is a tool_call with editor-joined paths; the next is a tool_call_update", () => {
    const translate = createTranslator(CWD);
    expect(translate(patch({ op: "tool", index: 1, tool: EDIT }))).toEqual([
        {
            sessionUpdate: "tool_call",
            toolCallId: "t1",
            title: "Edit: src/app.ts",
            kind: "edit",
            status: "in_progress",
            locations: [{ path: APP, line: 3 }],
            content: [{ type: "diff", path: APP, oldText: "a", newText: "b" }],
        },
    ]);
    expect(translate(patch({ op: "tool", index: 1, tool: { ...EDIT, status: "interrupted", content: [{ type: "text", text: "ok" }] } }))).toEqual([
        {
            sessionUpdate: "tool_call_update",
            toolCallId: "t1",
            // ACP has no "interrupted".
            status: "failed",
            locations: [{ path: APP, line: 3 }],
            content: [{ type: "content", content: { type: "text", text: "ok" } }],
        },
    ]);
});

test("image content becomes a resource_link at the mirror copy of the file", () => {
    const translate = createTranslator(CWD);
    const shot: TranscriptTool = {
        id: "t2",
        name: "Screenshot",
        category: "other",
        status: "completed",
        content: [{ type: "image", path: `${STATE_DIR}/records/artifacts/browser/shot.png` }],
    };
    expect(translate(patch({ op: "tool", index: 1, tool: shot }))).toEqual([
        {
            sessionUpdate: "tool_call",
            toolCallId: "t2",
            title: "Screenshot",
            kind: "other",
            status: "completed",
            content: [
                {
                    type: "content",
                    content: { type: "resource_link", uri: `${CWD_URL}/.intentic/records/artifacts/browser/shot.png`, name: "shot.png" },
                },
            ],
        },
    ]);
});

test("prose and thinking become message/thought chunks; a checklist on a replaced row becomes the ACP plan", () => {
    const translate = createTranslator(CWD);
    expect(translate(patch({ op: "text", index: 1, text: "hi" }))).toEqual([
        { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } },
    ]);
    expect(translate(patch({ op: "thinking", index: 1, text: "hmm" }))).toEqual([
        { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } },
    ]);
    expect(
        translate(patch({ op: "replace", index: 1, row: { role: "assistant", text: "", todos: [{ content: "step", status: "in_progress" }] } })),
    ).toEqual([{ sessionUpdate: "plan", entries: [{ content: "step", priority: "medium", status: "in_progress" }] }]);
    expect(translate(patch({ op: "replace", index: 1, row: { role: "assistant", text: "" } }))).toEqual([]);
});
