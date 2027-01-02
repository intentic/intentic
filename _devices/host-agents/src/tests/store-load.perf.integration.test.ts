import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TranscriptRowSchema } from "@intentic/sandbox-contract/events/transcript";
import { createHostAgents } from "../host-agents.js";
import { CALL } from "./world.js";

const FOLDERS = 5;
const PER_FOLDER = 20;
const ROWS_PER_CONVERSATION = 100;

test(`startup does not validate historical transcript rows until a conversation transcript is opened`, async () => {
    const home = await mkdtemp(join(tmpdir(), `host-agents-store-load-`));
    const dir = join(home, `conversations`);
    await mkdir(dir, { recursive: true });
    const rows = Array.from({ length: ROWS_PER_CONVERSATION }, (_, rowIndex) => ({
        role: rowIndex % 2 === 0 ? `user` : `assistant`,
        text: `message ${rowIndex}`,
        rowId: `r-${rowIndex}`,
    }));
    const targetId = `conv-0000`;
    const seenId = `conv-0005`;
    const files: Promise<void>[] = [];
    for (let index = 0; index < FOLDERS * PER_FOLDER; index += 1) {
        const id = `conv-${String(index).padStart(4, `0`)}`;
        const folder = `/work/folder-${index % FOLDERS}`;
        const storedRows = id === targetId ? [...rows, { role: `future_role`, text: `drop me` }] : rows;
        files.push(
            writeFile(
                join(dir, `${id}.json`),
                `${JSON.stringify({
                    v: 1,
                    id,
                    folder,
                    title: `Chat ${index}`,
                    provider: `claude`,
                    status: `idle`,
                    createdAt: 1_000 + index,
                    updatedAt: 2_000 + index,
                    turns: 50,
                    toolUses: 10,
                    rows: storedRows,
                })}\n`,
            ),
        );
    }
    // A corrupt record with non-array rows must still be skipped and logged on startup.
    files.push(writeFile(join(dir, `corrupt.json`), `${JSON.stringify({ v: 1, id: `corrupt`, folder: `/work/folder-0`, provider: `claude`, status: `idle`, createdAt: 1, updatedAt: 1, turns: 0, toolUses: 0, rows: `bad` })}\n`));
    await Promise.all(files);

    const logs: string[] = [];
    const folder0 = { root: `/work/folder-0`, place: { kind: `native` as const } };
    const parseSpy = jest.spyOn(TranscriptRowSchema, `safeParse`);
    let agents: ReturnType<typeof createHostAgents> | undefined;
    try {
        agents = createHostAgents({ home, log: (line) => logs.push(line) });
        const procedures = agents.proceduresFor(folder0).agents;
        const listed = await procedures.list?.(undefined, CALL);
        expect(listed?.agents).toHaveLength(PER_FOLDER);
        expect(listed?.agents[0]?.id).toBe(`conv-0095`);
        expect(listed?.agents.at(-1)?.id).toBe(targetId);
        expect(logs.some((line) => line.includes(`corrupt.json`))).toBe(true);

        // Marking another unopened conversation seen must not force row validation.
        const marked = await procedures.seen?.({ id: seenId }, CALL);
        expect(marked?.id).toBe(seenId);

        // Opening one transcript parses only its rows, drops unknown shapes, and reuses the parsed result on re-read.
        const first = await procedures.transcript?.({ id: targetId }, CALL);
        const second = await procedures.transcript?.({ id: targetId }, CALL);
        expect(first?.messages).toHaveLength(ROWS_PER_CONVERSATION);
        expect(first?.messages[0]?.text).toBe(`message 0`);
        expect(first?.messages.at(-1)?.text).toBe(`message ${ROWS_PER_CONVERSATION - 1}`);
        expect(second?.messages).toEqual(first?.messages);

        const measured = parseSpy.mock.calls.length;
        expect(measured).toBeGreaterThan(0);

        // Outside the measured count: restarting after `seen` keeps every row of the saved conversation intact.
        agents.close();
        agents = undefined;
        parseSpy.mockRestore();
        const reopened = createHostAgents({ home, log: () => undefined });
        try {
            const kept = await reopened.proceduresFor(folder0).agents.transcript?.({ id: seenId }, CALL);
            expect(kept?.messages).toHaveLength(ROWS_PER_CONVERSATION);
        } finally {
            reopened.close();
        }

        const result = `${listed?.agents.length ?? 0} listed, ${first?.messages.length ?? 0} valid rows, ${logs.length} skipped`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-store-load ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(ROWS_PER_CONVERSATION + 1);
        }
    } finally {
        agents?.close();
        parseSpy.mockRestore();
        await rm(home, { recursive: true, force: true });
    }
});
