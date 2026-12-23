import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { createNoteTouches, filesReadBy, type NoteTouch } from "./note-touches.js";

// What a turn's calls say it opened or wrote, one markdown file at a time.

const ROOT = WORKSPACE_ROOT;
const NOTE = "knowledge/decision/tea-over-coffee.md";

const touched = (...events: AgentEvent[]): readonly NoteTouch[] => {
    const fold = createNoteTouches(ROOT);
    for (const event of events) {
        fold.note(event);
    }
    return fold.reading();
};

const ran = (id: string, target: string, output = "", locations?: string[]): AgentEvent[] => [
    { kind: "tool_call", id, name: "Bash", category: "execute", status: "in_progress", target },
    { kind: "tool_call_update", id, status: "completed", content: [{ type: "text", text: output }] },
    ...(locations === undefined ? [] : [{ kind: "tool_call_update" as const, id, locations: locations.map((path) => ({ path })) }]),
];

test("a shell reader opens each file it is handed, wherever the agent stands", () => {
    expect(filesReadBy(`cat ${NOTE} knowledge/person/ada.md`, ROOT)).toEqual([NOTE, "knowledge/person/ada.md"]);
    expect(filesReadBy(`cd /work/knowledge && sed -n 1,40p "decision/tea-over-coffee.md" | head -5`, ROOT)).toEqual([NOTE]);
    expect(filesReadBy(`git status; tail -3 ./${NOTE}`, ROOT)).toEqual([NOTE]);
});

test("a search over the folder, a glob, a write and a path outside the workspace open nothing", () => {
    expect(filesReadBy("rg -l tea knowledge/", ROOT)).toEqual([]);
    expect(filesReadBy("cat knowledge/decision/*.md", ROOT)).toEqual([]);
    expect(filesReadBy(`cat > ${NOTE} <<'EOF'`, ROOT)).toEqual([]);
    expect(filesReadBy(`git add ${NOTE}`, ROOT)).toEqual([]);
    expect(filesReadBy("cat /etc/motd.md ../elsewhere/x.md", ROOT)).toEqual([]);
});

test("a read tool opens the file its card names", () => {
    expect(touched({ kind: "tool_call", id: "1", name: "Read", category: "read", status: "completed", target: `/work/${NOTE}`, locations: [{ path: NOTE }] })).toEqual([
        { path: NOTE, how: "opened" },
    ]);
});

test("a path a command prints alone on a line is kept with that command, and a listing's is not", () => {
    expect(touched(...ran("1", "kb read tea", `${NOTE}\n\n# Tea over coffee\nsee knowledge/person/ada.md too\n`))).toEqual([{ path: NOTE, how: "opened", printedBy: "kb read tea" }]);
    expect(touched(...ran("1", "kb find tea", `${NOTE}  Tea over coffee\n`))).toEqual([]);
});

test("a note a turn wrote is not opened by reading it back, and one it opened first was looked up", () => {
    const wrote = ran("1", "kb new --title Tea", `wrote ${NOTE}`, [NOTE]);
    expect(touched(...wrote, ...ran("2", `cat ${NOTE}`))).toEqual([{ path: NOTE, how: "written" }]);
    expect(touched(...ran("1", `cat ${NOTE}`), { kind: "tool_call", id: "2", name: "Edit", category: "edit", status: "completed", locations: [{ path: NOTE }] })).toEqual([
        { path: NOTE, how: "opened" },
        { path: NOTE, how: "written" },
    ]);
});
