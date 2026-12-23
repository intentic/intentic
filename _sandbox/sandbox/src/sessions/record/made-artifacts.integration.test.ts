import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { madeArtifacts } from "./made-artifacts.js";

// Which files of the artifacts folder a turn left there, over a real folder whose files all changed a moment ago: what
// differs from test to test is when the turn's calls ran and what they said.

const FOLDER = ARTIFACTS_DIR.slice(0, -1);
const MINUTE = 60_000;

let root: string;
let wrote: number;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "made-artifacts-"));
    wrote = Date.now();
});
afterEach(() => rm(root, { recursive: true, force: true }));

const put = async (...paths: string[]): Promise<void> => {
    for (const path of paths) {
        const file = join(root, FOLDER, path);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, "x");
    }
};

// A command that ran as the files were written, or one that had long ended by then.
const during = (command: string, printed = ""): TranscriptTool => ({
    id: command,
    name: "Bash",
    category: "execute",
    status: "completed",
    target: command,
    startedAt: wrote - 1_000,
    endedAt: wrote + 5_000,
    content: [{ type: "text", text: printed }],
});
const before = (command: string, printed?: string): TranscriptTool => ({ ...during(command, printed), startedAt: wrote - 10 * MINUTE, endedAt: wrote - 9 * MINUTE });

const turn = (...tools: TranscriptTool[]): TranscriptRow[] => [
    { role: "user", text: "Audit it", sentAt: wrote - 15 * MINUTE },
    { role: "assistant", text: "Done.", openedAt: wrote - 14 * MINUTE, tools },
];

const made = async (rows: readonly TranscriptRow[]): Promise<string[]> =>
    (await madeArtifacts(rows, root, wrote + 5_000)).map((path) => path.slice(ARTIFACTS_DIR.length)).toSorted();

test("a file a call was given by its path, whenever in the turn it was written and from whichever copy the path is spelled", async () => {
    await put("audit/report.md", "audit/notes.log", "other/plan.md");
    expect(await made(turn(before(`node render.mjs --out /history/worktrees/a/${FOLDER}/audit/report.md &`)))).toEqual(["audit/report.md"]);
});

test("a file by a tool that writes, never by one that reads", async () => {
    await put("audit/report.md");
    const call = (category: TranscriptTool["category"]): TranscriptTool => ({ id: "1", name: "T", category, status: "completed", locations: [{ path: `${FOLDER}/audit/report.md` }] });
    expect(await made(turn(call("edit")))).toEqual(["audit/report.md"]);
    expect(await made(turn(call("read")))).toEqual([]);
});

test("what changed in a folder while a command worked in it, below it and beside a path it was given", async () => {
    await put("audit/report.md", "audit/shots/one.png", "audit/deep/er/two.mp4", "other/plan.md");
    expect(await made(turn(during(`node render.mjs ${FOLDER}/audit`)))).toEqual(["audit/deep/er/two.mp4", "audit/report.md", "audit/shots/one.png"]);
    // Beside the script it ran: that folder, not the ones in it.
    expect(await made(turn(during(`cd /work/${FOLDER}/audit && node ${FOLDER}/audit/render.mjs`)))).toContain("audit/report.md");
    expect(await made(turn(during(`node ${FOLDER}/audit/render.mjs`)))).toEqual(["audit/report.md"]);
});

test("another conversation's file in the same folder is not the turn's: no call of it was running as that changed", async () => {
    await put("audit/theirs.md");
    expect(await made(turn(before(`ls ${FOLDER}/audit`), during("pnpm test")))).toEqual([]);
});

test("a path a command printed as it wrote it, but not one it printed earlier", async () => {
    await put("audit/report.md");
    expect(await made(turn(during("node render.mjs", `wrote ${root}/${FOLDER}/audit/report.md.`)))).toEqual(["audit/report.md"]);
    expect(await made(turn(before("git status", `${FOLDER}/audit/report.md`)))).toEqual([]);
});

test("paths spelled from a variable or a step into the folder", async () => {
    await put("audit/report.md", "summary.md", "elsewhere/plan.md");
    expect(await made(turn(before(`A=/work/${FOLDER}; cp /tmp/r.md $A/audit/report.md; cp /tmp/s.md "\${A}/summary.md"`)))).toEqual(["audit/report.md", "summary.md"]);
    expect(await made(turn(during(`cd ${FOLDER} && node make.mjs > summary.md`)))).toEqual(["summary.md"]);
    // The folder never pointed at, so the same names mean files of the code.
    expect(await made(turn(during("cat audit/report.md summary.md")))).toEqual([]);
    expect(await made(turn(before(`A=/work/${FOLDER}; cat $A/../../../etc/report.md`)))).toEqual([]);
});

test("only what a person opens, and never what the sandbox files there, a dependency or a link", async () => {
    await put("audit/run.sh", "audit/out.txt", "audit/node_modules/kit/README.md", "audit/.cache/page.html", "browser/page.png", "pages/one.html", "audit/deck.pptx");
    await symlink(join(root, FOLDER, "audit/deck.pptx"), join(root, FOLDER, "audit/link.pptx"));
    expect(await made(turn(during(`node all.mjs ${FOLDER}/audit ${FOLDER}/browser ${FOLDER}/browser/page.png ${FOLDER}/pages/one.html`)))).toEqual(["audit/deck.pptx"]);
});

test("a file from before the turn is not its own, and a subagent's calls are", async () => {
    await put("audit/report.md");
    const reads = turn(during(`cat ${FOLDER}/audit/report.md`)).map((row) => ({ ...row, ...(row.sentAt === undefined ? { openedAt: wrote + MINUTE } : { sentAt: wrote + MINUTE }) }));
    const later = reads.map((row) => ({ ...row, ...(row.tools === undefined ? {} : { tools: row.tools.map((tool) => ({ ...tool, startedAt: wrote + MINUTE, endedAt: wrote + MINUTE })) }) }));
    expect(await madeArtifacts(later, root, wrote + 2 * MINUTE)).toEqual([]);
    const delegated: TranscriptTool = { id: "t", name: "Task", category: "think", status: "completed", children: [during(`cp /tmp/r.md ${FOLDER}/audit/report.md`)] };
    expect(await made(turn(delegated))).toEqual(["audit/report.md"]);
});

test("a workspace with no such folder, and a turn that never came near it", async () => {
    expect(await made(turn(during(`ls ${FOLDER}/audit`)))).toEqual([]);
    await put("audit/report.md");
    expect(await made(turn(during("pnpm test")))).toEqual([]);
    expect(await made([])).toEqual([]);
});
