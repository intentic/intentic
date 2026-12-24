import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { FILE_DRAFT_MAX_CHARS, FileDrafts } from "./file-draft.js";

const drain = (frames: Generator<AgentEvent>): AgentEvent[] => [...frames];

describe("FileDrafts", () => {
    it("streams a Write's content once its file is named, at most every so often, and the rest when the block stops", () => {
        let now = 0;
        const drafts = new FileDrafts(WORKSPACE_ROOT, () => now);
        drafts.start(undefined, 1, { type: "tool_use", id: "call-1", name: "Write" });
        // No file yet: nothing to draw it over.
        expect(drain(drafts.delta(undefined, 1, `{"file_path":"${WORKSPACE_ROOT}/docs/re`))).toEqual([]);
        expect(drain(drafts.delta(undefined, 1, `port.md","content":"# Title`))).toEqual([
            { kind: "file_draft", callId: "call-1", path: "docs/report.md", op: "write", at: 0, text: "# Title" },
        ]);
        now = 50;
        expect(drain(drafts.delta(undefined, 1, `\\nBody`))).toEqual([]);
        now = 400;
        expect(drain(drafts.delta(undefined, 1, ` text`))).toEqual([
            { kind: "file_draft", callId: "call-1", path: "docs/report.md", op: "write", at: 7, text: "\nBody text" },
        ]);
        expect(drain(drafts.delta(undefined, 1, `.\\n"}`))).toEqual([]);
        expect(drain(drafts.stop(undefined, 1))).toEqual([
            { kind: "file_draft", callId: "call-1", path: "docs/report.md", op: "write", at: 17, text: ".\n" },
        ]);
        // Its result lets the draft go, once.
        expect(drain(drafts.settled("call-1"))).toEqual([{ kind: "file_draft", callId: "call-1", path: "docs/report.md", op: "write", at: 0, text: "", done: true }]);
        expect(drain(drafts.settled("call-1"))).toEqual([]);
    });

    it("sends an Edit's old text whole on its first frame, then the replacement, and replace_all once known", () => {
        let now = 0;
        const drafts = new FileDrafts(WORKSPACE_ROOT, () => now);
        drafts.start(undefined, 0, { type: "tool_use", id: "e1", name: "Edit" });
        // The replacement means nothing until the text it replaces is whole.
        expect(drain(drafts.delta(undefined, 0, `{"file_path":"notes.md","old_string":"old par`))).toEqual([]);
        expect(drain(drafts.delta(undefined, 0, `t","new_string":"new`))).toEqual([
            { kind: "file_draft", callId: "e1", path: "notes.md", op: "edit", at: 0, text: "new", old: "old part" },
        ]);
        now = 200;
        expect(drain(drafts.delta(undefined, 0, ` part","replace_all":true}`))).toEqual([
            { kind: "file_draft", callId: "e1", path: "notes.md", op: "edit", at: 3, text: " part", replaceAll: true },
        ]);
        expect(drain(drafts.stop(undefined, 0))).toEqual([]);
    });

    it("drafts nothing for a file outside the workspace, nor settles one", () => {
        const drafts = new FileDrafts(WORKSPACE_ROOT, () => 0);
        drafts.start(undefined, 0, { type: "tool_use", id: "out", name: "Write" });
        expect(drain(drafts.delta(undefined, 0, `{"file_path":"/etc/passwd","content":"root"}`))).toEqual([]);
        expect(drain(drafts.stop(undefined, 0))).toEqual([]);
        expect(drain(drafts.settled("out"))).toEqual([]);
    });

    it("stops at the cap, saying so once, and streams nothing after", () => {
        let now = 0;
        const drafts = new FileDrafts(WORKSPACE_ROOT, () => now);
        drafts.start(undefined, 0, { type: "tool_use", id: "big", name: "Write" });
        const big = "x".repeat(FILE_DRAFT_MAX_CHARS + 10);
        const [frame] = drain(drafts.delta(undefined, 0, `{"file_path":"big.txt","content":"${big}`));
        expect(frame).toMatchObject({ kind: "file_draft", at: 0, truncated: true });
        expect(frame !== undefined && frame.kind === "file_draft" ? frame.text.length : 0).toBe(FILE_DRAFT_MAX_CHARS);
        now = 1000;
        expect(drain(drafts.delta(undefined, 0, `more"}`))).toEqual([]);
        expect(drain(drafts.stop(undefined, 0))).toEqual([]);
        // Still ended by its result, so a viewer drops it.
        expect(drain(drafts.settled("big"))).toHaveLength(1);
    });

    it("keeps a subagent's blocks apart from the main thread's, whose indexes count from zero too", () => {
        const drafts = new FileDrafts(WORKSPACE_ROOT, () => 0);
        drafts.start(undefined, 0, { type: "tool_use", id: "main", name: "Write" });
        drafts.start("task-1", 0, { type: "tool_use", id: "sub", name: "Write" });
        expect(drain(drafts.delta("task-1", 0, `{"file_path":"b.md","content":"sub"`))).toEqual([
            { kind: "file_draft", callId: "sub", path: "b.md", op: "write", at: 0, text: "sub" },
        ]);
        // A new message on the subagent's thread forgets its blocks, not the main thread's.
        drafts.reset("task-1");
        expect(drain(drafts.delta(undefined, 0, `{"file_path":"a.md","content":"main"`))).toEqual([
            { kind: "file_draft", callId: "main", path: "a.md", op: "write", at: 0, text: "main" },
        ]);
        expect(drain(drafts.delta("task-1", 0, `more`))).toEqual([]);
    });
});
