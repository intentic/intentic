import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { pino } from "pino";
import { createNamedArtifacts, nameArtifacts } from "./named-artifacts.js";
import { fileTranscriptRecord } from "../transcript-record.js";

const FOLDER = ARTIFACTS_DIR.slice(0, -1);
const ROOT = WORKSPACE_ROOT;

const said = (text: string, ...tools: TranscriptTool[]): TranscriptRow => ({ role: "assistant", text, ...(tools.length > 0 ? { tools } : {}) });
const ran = (command: string): TranscriptTool => ({ id: command, name: "Bash", category: "execute", status: "completed", target: command });
const nothing = async (): Promise<readonly TranscriptRow[]> => [];

// What each row names, looked up over a workspace holding `files` and every folder above them.
const named = async (rows: readonly TranscriptRow[], files: readonly string[], earlier = nothing): Promise<Record<string, string>[]> => {
    const holds = async (path: string): Promise<boolean> => files.some((file) => file === path || file.startsWith(`${path}/`));
    const found = await nameArtifacts(rows, earlier, ROOT, holds);
    return found.map((artifacts) => Object.fromEntries(artifacts.map(({ name, path }) => [name, path])));
};

describe("which artifact a message names", () => {
    const FILES = [`${FOLDER}/blood-port/cut-over.md`, `${FOLDER}/blood-port/upstream-reports.md`, `${FOLDER}/blood-port/reports/a.md`, "intentic/README.md"];

    // The message that opened on "Can't find cut-over.md" (2026-12-23).
    test("a path from the artifacts folder, and a bare name beside it", async () => {
        expect(await named([said("The plan is [cut-over.md](blood-port/cut-over.md); the bugs are in `upstream-reports.md`.")], FILES)).toEqual([
            { "blood-port/cut-over.md": `${FOLDER}/blood-port/cut-over.md`, "upstream-reports.md": `${FOLDER}/blood-port/upstream-reports.md` },
        ]);
    });

    test("a full path from any copy, a line and a closing slash left off, and a folder", async () => {
        const text = `See \`/work/${FOLDER}/blood-port/cut-over.md:12\` and \`/history/worktrees/a/${FOLDER}/blood-port/reports/\`.`;
        expect(await named([said(text)], FILES)).toEqual([
            {
                [`/work/${FOLDER}/blood-port/cut-over.md`]: `${FOLDER}/blood-port/cut-over.md`,
                [`/history/worktrees/a/${FOLDER}/blood-port/reports`]: `${FOLDER}/blood-port/reports`,
            },
        ]);
    });

    test("a bare name, from the folder the turn worked in or the path a command wrote", async () => {
        const inFolder = [said("", ran(`cd /work/${FOLDER}/blood-port && cat > upstream-reports.md`)), said("Filed in `upstream-reports.md`.")];
        expect((await named(inFolder, FILES))[1]).toEqual({ "upstream-reports.md": `${FOLDER}/blood-port/upstream-reports.md` });
        const byPath = [said("", ran(`cp /tmp/a.md /work/${FOLDER}/blood-port/reports/a.md`)), said("Filed in `a.md`.")];
        expect((await named(byPath, FILES))[1]).toEqual({ "a.md": `${FOLDER}/blood-port/reports/a.md` });
    });

    test("a bare folder, closed by a slash, that the turn worked in", async () => {
        const rows = [said("", ran(`cp /tmp/a.md /work/${FOLDER}/blood-port/reports/a.md`)), said("Everything is in `blood-port/`, the drafts in `reports/`.")];
        expect((await named(rows, FILES))[1]).toEqual({ "blood-port": `${FOLDER}/blood-port`, reports: `${FOLDER}/blood-port/reports` });
    });

    test("the one the conversation wrote last, where two folders hold the name", async () => {
        const files = [`${FOLDER}/one/report.md`, `${FOLDER}/two/report.md`];
        const rows = [said("", ran(`cat /work/${FOLDER}/one/report.md`)), said("", ran(`cat /work/${FOLDER}/two/report.md`)), said("See `report.md`.")];
        expect((await named(rows, files))[2]).toEqual({ "report.md": `${FOLDER}/two/report.md` });
    });

    test("a picture shown is itself while it stands, and the sandbox's copy of it once it is gone", async () => {
        const [shot, copy] = [`${FOLDER}/browser/after.png`, `${FOLDER}/shown/c1/0a1b/after.png`];
        const looked: TranscriptTool = { id: "r1", name: "Read", category: "read", status: "completed", target: `/work/${shot}`, content: [{ type: "image", path: copy }] };
        const rows = [said("", looked), said("It reads well now: `after.png`.")];
        expect((await named(rows, [shot, copy]))[1]).toEqual({ "after.png": shot });
        expect((await named(rows, [copy]))[1]).toEqual({ "after.png": copy });
    });

    test("not a file of the code that shares its name", async () => {
        const files = [...FILES, `${FOLDER}/blood-port/README.md`];
        const rows = [said("", ran(`ls /work/${FOLDER}/blood-port`)), said("", ran("sed -i s/a/b/ /work/intentic/README.md")), said("Updated `README.md`.")];
        expect((await named(rows, files))[2]).toEqual({});
    });

    test("nothing for a file that is not there, a name nobody spelled out, or anyone else's words", async () => {
        const rows = [said("See `blood-port/gone.md`, `upstream-reports.md` and `useChat`."), { role: "user" as const, text: "read `blood-port/cut-over.md`" }];
        expect(await named(rows, FILES)).toEqual([{}, {}]);
    });

    test("asks for earlier turns only when a name is not settled by this one", async () => {
        const asked: string[] = [];
        const earlier = async (): Promise<readonly TranscriptRow[]> => {
            asked.push("earlier");
            return [said("", ran(`mkdir -p /work/${FOLDER}/blood-port`))];
        };
        await named([said(`Wrote \`/work/${FOLDER}/blood-port/cut-over.md\`.`)], FILES, earlier);
        expect(asked).toEqual([]);
        expect(await named([said("See `upstream-reports.md` and `cut-over.md`.")], FILES, earlier)).toEqual([
            { "upstream-reports.md": `${FOLDER}/blood-port/upstream-reports.md`, "cut-over.md": `${FOLDER}/blood-port/cut-over.md` },
        ]);
        expect(asked).toEqual(["earlier"]);
    });
});

describe("over the conversations' records", () => {
    let base: string;
    let historyRoot: string;
    let workspaceRoot: string;
    beforeEach(async () => {
        base = await mkdtemp(join(tmpdir(), "named-artifacts-"));
        historyRoot = join(base, "history");
        workspaceRoot = join(base, "work");
    });

    const put = async (path: string): Promise<void> => {
        const file = join(workspaceRoot, FOLDER, path);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, "x");
    };

    test("every artifact the owner's conversations name, a subagent's words aside, read again only once a record changed", async () => {
        const record = fileTranscriptRecord(historyRoot);
        const roster = [{ id: "fox-aaaa" }, { id: "owl-bbbb" }, { id: "sub-fox-cccc", parent: "fox-aaaa" }];
        await put("plan/a.md");
        await put("plan/b.md");
        await put("child/c.md");
        await put("plan/talk.mp4");
        // One the turn already looked up and one it left unsaid, one from before the sandbox did, one only a subagent said.
        await record.append("fox-aaaa", [{ ...said("Done: `a.md`."), artifacts: [{ name: "a.md", path: `${FOLDER}/plan/a.md` }], made: [`${FOLDER}/plan/talk.mp4`] }]);
        await record.append("owl-bbbb", [said(`Wrote ${FOLDER}/plan/b.md`)]);
        await record.append("sub-fox-cccc", [said(`Wrote ${FOLDER}/child/c.md`)]);
        const reads: string[] = [];
        const open = () =>
            createNamedArtifacts({
                historyRoot,
                workspaceRoot,
                record: {
                    ...record,
                    stored: async (id) => {
                        reads.push(id);
                        return record.stored(id);
                    },
                },
                roster: () => roster,
                logger: pino({ enabled: false }),
            });
        const artifacts = open();
        expect([...(await artifacts.all())].toSorted()).toEqual([`${FOLDER}/plan/a.md`, `${FOLDER}/plan/b.md`, `${FOLDER}/plan/talk.mp4`]);
        expect(reads).toEqual(["fox-aaaa", "owl-bbbb"]);

        // Kept across a restart, and only the grown record is read.
        await record.append("owl-bbbb", [said(`And ${FOLDER}/child/c.md`)]);
        expect([...(await open().all())].toSorted()).toEqual([`${FOLDER}/child/c.md`, `${FOLDER}/plan/a.md`, `${FOLDER}/plan/b.md`, `${FOLDER}/plan/talk.mp4`]);
        expect(reads).toEqual(["fox-aaaa", "owl-bbbb", "owl-bbbb"]);

        // A purged conversation holds nothing any more.
        roster.splice(0, 1);
        expect([...(await artifacts.all())].toSorted()).toEqual([`${FOLDER}/child/c.md`, `${FOLDER}/plan/b.md`]);
    });

    // One table row quoted as code stopped every disk-pressure clean-up for a day (2026-12-25).
    test("prose quoted as code, or a folder no disk could hold, hides no other name", async () => {
        const record = fileTranscriptRecord(historyRoot);
        await put("plan/a.md");
        await put("plan/b.md");
        const quoted = `| plan/ | ${"what it found, ".repeat(60)}|`;
        const rows = [
            // A folder the work spells out is tried for the names beside it, whatever its length.
            said("", ran(`ls /work/${FOLDER}/${"x".repeat(300)}`)),
            said("", ran(`cat /work/${FOLDER}/plan/a.md`)),
            said(`\`${quoted}\` is from \`a.md\`, not \`gone.md\`; the rest is in \`${FOLDER}/plan/b.md\`.`),
        ];
        await record.append("fox-aaaa", rows);
        const artifacts = createNamedArtifacts({ historyRoot, workspaceRoot, record, roster: () => [{ id: "fox-aaaa" }], logger: pino({ enabled: false }) });
        expect([...(await artifacts.all())].toSorted()).toEqual([`${FOLDER}/plan/a.md`, `${FOLDER}/plan/b.md`]);
        expect((await artifacts.inTurn("fox-aaaa", rows))[2]?.map(({ name }) => name).toSorted()).toEqual([`${FOLDER}/plan/b.md`, "a.md"]);
    });
});
