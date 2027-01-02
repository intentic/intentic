import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { createHostAgents } from "../host-agents.js";
import { CALL } from "./world.js";

const TARGET_COUNT = 100;
const OTHER_FOLDERS = 3;

test(`batch archive, unarchive and autoApprove broadcast the roster once per batch`, async () => {
    const home = await mkdtemp(join(tmpdir(), `host-agents-roster-batch-`));
    const dir = join(home, `conversations`);
    await mkdir(dir, { recursive: true });
    const targetIds: string[] = [];
    const writes: Promise<void>[] = [];
    for (let index = 0; index < TARGET_COUNT * (OTHER_FOLDERS + 1); index += 1) {
        const id = `conv-${String(index).padStart(4, `0`)}`;
        const folderIndex = index % (OTHER_FOLDERS + 1);
        if (folderIndex === 0) {
            targetIds.push(id);
        }
        writes.push(
            writeFile(
                join(dir, `${id}.json`),
                `${JSON.stringify({
                    v: 1,
                    id,
                    folder: `/work/folder-${folderIndex}`,
                    title: `Chat ${index}`,
                    provider: `claude`,
                    status: `idle`,
                    createdAt: 1_000 + index,
                    updatedAt: 2_000 + index,
                    turns: 1,
                    toolUses: 0,
                    rows: [],
                })}\n`,
            ),
        );
    }
    await Promise.all(writes);

    const folder0 = { root: `/work/folder-0`, place: { kind: `native` as const } };
    const agents = createHostAgents({ home, log: () => undefined });
    let broadcastCards = 0;
    let latestRoster: readonly AgentSummary[] = [];
    const unsubscribe = agents.subscribe(folder0.root, (event) => {
        if (event.kind === `agents`) {
            broadcastCards += event.agents.length;
            latestRoster = event.agents;
        }
    });
    try {
        const procedures = agents.proceduresFor(folder0).agents;
        const archived = await procedures.archive?.({ ids: targetIds }, CALL);
        expect(archived?.moved).toHaveLength(TARGET_COUNT);
        expect(archived?.failed).toEqual([]);
        expect(latestRoster).toEqual([]);

        const restored = await procedures.unarchive?.({ ids: targetIds }, CALL);
        expect(restored?.moved).toHaveLength(TARGET_COUNT);
        expect(latestRoster).toHaveLength(TARGET_COUNT);

        const toggled = await procedures.autoApprove?.({ ids: targetIds, on: false }, CALL);
        expect(toggled?.agents).toHaveLength(TARGET_COUNT);
        expect(latestRoster).toHaveLength(TARGET_COUNT);
        expect(latestRoster.every((card) => card.autoApprove === undefined)).toBe(true);
        expect(latestRoster[0]?.id).toBe(targetIds.at(-1));
        expect(latestRoster.at(-1)?.id).toBe(targetIds[0]);

        const result = `${archived?.moved.length ?? 0} archived, ${restored?.moved.length ?? 0} unarchived, ${toggled?.agents.length ?? 0} toggled, final=${latestRoster.length} top=${latestRoster[0]?.id ?? ``}`;
        if (process.env[`INTENTIC_PERF_PROBE`]) {
            process.stdout.write(`PERF host-agents-roster-batch ${broadcastCards} ${result}\n`);
        } else {
            expect(broadcastCards).toBeLessThanOrEqual(TARGET_COUNT * 2);
        }
    } finally {
        unsubscribe();
        agents.close();
        await rm(home, { recursive: true, force: true });
    }
});
