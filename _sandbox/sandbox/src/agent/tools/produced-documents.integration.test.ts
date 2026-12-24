import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanProducedDocuments } from "./produced-documents.js";

/* Which deliverables a scan finds on disk: written after the command started, by the dirty list or by a name the
   command gave, and nothing else. A real tree, since a stat's ctime is the whole of the attribution. */

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) {
        rmSync(root, { recursive: true, force: true });
    }
});

const write = (root: string, path: string): void => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), "bytes");
};

// Longer than the kernel's timestamp tick, so a write lands clearly before or after the command's start.
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 25));

// A checkout where a command that started `since` wrote each of `files`.
const wrote = async (...files: readonly string[]): Promise<{ readonly root: string; readonly since: number }> => {
    const root = mkdtempSync(join(tmpdir(), "produced-documents-"));
    roots.push(root);
    write(root, "old/brief.docx");
    await tick();
    const since = Date.now();
    await tick();
    for (const file of files) {
        write(root, file);
    }
    return { root, since };
};
const scanOf = (root: string, dirty: readonly string[], effectiveCwd = root, notes?: readonly string[]) =>
    scanProducedDocuments({ localCwd: root, effectiveCwd }, async () => dirty, ...(notes === undefined ? [] : [async () => notes]));

test("a deliverable git lists as dirty is found when the command wrote it; one written before, and source, are not", async () => {
    const { root, since } = await wrote("decks/q3.pptx", "make_deck.py");
    expect(await scanOf(root, ["old/brief.docx", "decks/q3.pptx", "make_deck.py"])(since, [])).toEqual(["decks/q3.pptx"]);
});

// The root the agent sees is not where an isolated turn's files are for the daemon.
test("a file git never lists is found when the command names it, absolutely by the agent's root or from it", async () => {
    const { root, since } = await wrote("build/report.pdf", "build/site/index.html");
    expect(await scanOf(root, [], WORKSPACE_ROOT)(since, [`weasyprint page.html ${WORKSPACE_ROOT}/build/report.pdf`, "wrote ./build/site/index.html"])).toEqual([
        "build/report.pdf",
        "build/site/index.html",
    ]);
});

test("a name that climbs out of the workspace, a missing file, and a locked state file are never reported", async () => {
    const locked = `${STATE_DIR}/secrets/auth/export.pdf`;
    const { root, since } = await wrote(locked);
    expect(await scanOf(root, [locked, "gone.docx"])(since, ["cp ../../etc/secret.pdf /elsewhere/copy.pdf"])).toEqual([]);
});

test("a dirty list that cannot be read still leaves the named files", async () => {
    const { root, since } = await wrote("letter.docx");
    const scan = scanProducedDocuments({ localCwd: root, effectiveCwd: root }, () => Promise.reject(new Error("git is gone")));
    expect(await scan(since, ["python letter.py > letter.docx"])).toEqual(["letter.docx"]);
});

test("markdown counts in a folder of notes, and nowhere else", async () => {
    const { root, since } = await wrote("knowledge/decision/failover.md", "knowledge/tea.md", "README.md");
    const dirty = ["knowledge/tea.md", "README.md"];
    expect(await scanOf(root, dirty, root, ["knowledge"])(since, ["Failover goes to z440  knowledge/decision/failover.md", "see README.md"])).toEqual([
        "knowledge/decision/failover.md",
        "knowledge/tea.md",
    ]);
    expect(await scanOf(root, dirty)(since, [])).toEqual([]);
});
