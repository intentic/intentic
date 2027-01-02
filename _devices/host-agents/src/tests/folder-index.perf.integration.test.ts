import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostState } from "../state.js";
import type { StoredConversation } from "../store.js";

const FOLDERS = 5;
const ACTIVE_PER_FOLDER = 20;
const ARCHIVED_PER_FOLDER = 180;
const PER_FOLDER = ACTIVE_PER_FOLDER + ARCHIVED_PER_FOLDER;
const REPEATS = 100;

test(`cardsOf and unsubscribed broadcasts do not rescan records from other folders or archived buckets`, async () => {
    const home = await mkdtemp(join(tmpdir(), `host-agents-folder-index-`));
    const dir = join(home, `conversations`);
    await mkdir(dir, { recursive: true });
    const writes: Promise<void>[] = [];
    for (let folderIndex = 0; folderIndex < FOLDERS; folderIndex += 1) {
        for (let local = 0; local < PER_FOLDER; local += 1) {
            const globalIndex = folderIndex * PER_FOLDER + local;
            const id = `conv-${String(globalIndex).padStart(4, `0`)}`;
            const archived = local >= ACTIVE_PER_FOLDER;
            const payload: StoredConversation = {
                v: 1,
                id,
                folder: `/work/folder-${folderIndex}`,
                title: `Chat ${globalIndex}`,
                provider: `claude`,
                status: `idle`,
                createdAt: 1_000 + globalIndex,
                updatedAt: 2_000 + globalIndex,
                turns: 1,
                toolUses: 0,
                rows: [],
            };
            if (archived) {
                payload.archivedAt = 3_000 + globalIndex;
            }
            writes.push(writeFile(join(dir, `${id}.json`), `${JSON.stringify(payload)}\n`));
        }
    }
    await Promise.all(writes);

    const state = new HostState({ home, log: () => undefined });
    try {
        await state.loaded;
        expect(state.records.size).toBe(FOLDERS * PER_FOLDER);

        let folderReads = 0;
        for (const record of state.records.values()) {
            const folderValue = record.folder;
            Object.defineProperty(record, `folder`, {
                enumerable: true,
                configurable: true,
                get: () => {
                    folderReads += 1;
                    return folderValue;
                },
            });
        }

        const target = `/work/folder-0`;
        let activeIds: string[] = [];
        for (let round = 0; round < REPEATS; round += 1) {
            activeIds = state.cardsOf(target, false).map((card) => card.id);
            state.broadcast(target);
        }
        const archivedIds = state.cardsOf(target, true).map((card) => card.id);
        const measured = folderReads;

        expect(activeIds).toHaveLength(ACTIVE_PER_FOLDER);
        expect(activeIds[0]).toBe(`conv-0019`);
        expect(activeIds.at(-1)).toBe(`conv-0000`);
        expect(archivedIds).toHaveLength(ARCHIVED_PER_FOLDER);
        expect(archivedIds[0]).toBe(`conv-0199`);

        // Verify bucket transition on archive keeps active and archived indexes exact.
        const firstRecord = state.records.get(`conv-0000`);
        expect(firstRecord?.id).toBe(`conv-0000`);
        if (firstRecord !== undefined) {
            state.amend(firstRecord, { archivedAt: 9_999 });
        }
        expect(state.cardsOf(target, false)).toHaveLength(ACTIVE_PER_FOLDER - 1);
        expect(state.cardsOf(target, true)).toHaveLength(ARCHIVED_PER_FOLDER + 1);

        const result = `active=${activeIds.length} top=${activeIds[0] ?? ``} archived=${archivedIds.length}`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-folder-index ${measured} ${result}\n`);
        } else {
            expect(measured).toBe(0);
        }
    } finally {
        state.interruptAll();
        state.connections.closeAll();
        await rm(home, { recursive: true, force: true });
    }
});
