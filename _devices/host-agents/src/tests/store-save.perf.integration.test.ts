import * as fsp from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { conversationStore, type StoredConversation, StoredConversationSchema } from "../store.js";

const BURST = 40;
const ROW_COUNT = 200;

test(`concurrent saves to one conversation coalesce instead of writing and deleting a staging file per call`, async () => {
    const home = await fsp.mkdtemp(join(tmpdir(), `host-agents-store-save-`));
    const base: StoredConversation = {
        v: 1,
        id: `otter-k7mq`,
        folder: `/work/project`,
        title: `Initial`,
        provider: `claude`,
        status: `idle`,
        createdAt: 1_000,
        updatedAt: 1_000,
        turns: 100,
        toolUses: 20,
        rows: Array.from({ length: ROW_COUNT }, (_, index) => ({
            role: index % 2 === 0 ? (`user` as const) : (`assistant` as const),
            text: `line ${index}`,
            rowId: `r-${index}`,
        })),
    };
    const store = conversationStore(home, () => undefined);
    const writeSpy = jest.spyOn(fsp, `writeFile`);
    const mkdirSpy = jest.spyOn(fsp, `mkdir`);
    try {
        // Cold burst (directory does not exist yet), then warm burst (directory already exists).
        await Promise.all(
            Array.from({ length: BURST }, (_, index) =>
                store.save({ ...base, title: `title-${index + 1}`, updatedAt: 1_001 + index }),
            ),
        );
        await Promise.all(
            Array.from({ length: BURST }, (_, index) =>
                store.save({ ...base, title: `title-${BURST + index + 1}`, updatedAt: 1_001 + BURST + index }),
            ),
        );
        const writes = writeSpy.mock.calls.length;
        const mkdirs = mkdirSpy.mock.calls.length;
        const measured = writes + mkdirs;
        expect(writes).toBeGreaterThan(0);

        const raw = await fsp.readFile(join(home, `conversations`, `${base.id}.json`), `utf8`);
        const saved = StoredConversationSchema.parse(JSON.parse(raw));
        expect(saved.title).toBe(`title-${BURST * 2}`);
        expect(saved.updatedAt).toBe(1_000 + BURST * 2);
        expect(saved.rows).toHaveLength(ROW_COUNT);

        // Outside the measured count: a concurrent remove must win over an in-flight save, and external dir deletion recovers.
        writeSpy.mockRestore();
        mkdirSpy.mockRestore();
        await Promise.all([store.save({ ...base, title: `late` }), store.remove(base.id)]);
        expect(await fsp.readdir(join(home, `conversations`))).toEqual([]);
        await fsp.rm(join(home, `conversations`), { recursive: true, force: true });
        await store.save({ ...base, title: `recreated` });
        const recreated = StoredConversationSchema.parse(JSON.parse(await fsp.readFile(join(home, `conversations`, `${base.id}.json`), `utf8`)));
        expect(recreated.title).toBe(`recreated`);

        const result = `${saved.title} updatedAt=${saved.updatedAt} rows=${saved.rows.length}`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-store-save ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(3);
        }
    } finally {
        writeSpy.mockRestore();
        mkdirSpy.mockRestore();
        await fsp.rm(home, { recursive: true, force: true });
    }
});
