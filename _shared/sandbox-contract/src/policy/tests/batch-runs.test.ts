import { STATE_DIR } from "@intentic/constants";
import { ConversationIdSchema } from "../../schemas/agent.js";
import { type BatchRunKind, batchConversationId, batchResultPath, batchRunIdAt, batchRunPrefix, batchTurnBody, parseBatchFile } from "../batch-runs.js";

// The two real layouts this fits: one fans out over items, one where a run is the item.
const FANNED: BatchRunKind = { runsDir: `records/artifacts/acceptance`, prefix: `xt`, scanRuns: 10 };
const SINGLE: BatchRunKind = { runsDir: `records/chores/runs`, prefix: `mt`, scanRuns: 30 };

test(`run ids sort by the moment they were minted, across a digit boundary too, and never repeat within one`, () => {
    // Unpadded toString(36) sorts the shorter string first, not the smaller number.
    const boundary = 36 ** 7;
    expect(batchRunIdAt(boundary - 1) < batchRunIdAt(boundary)).toBe(true);
    expect(new Set(Array.from({ length: 50 }, () => batchRunIdAt(1_700_000_000_000))).size).toBe(50);
});

test(`a conversation id carries its kind's prefix and whole run id, whatever is cut to keep it valid`, () => {
    expect([batchConversationId(FANNED, `r5k2`, `checkout-flow`), batchConversationId(SINGLE, `r5k2a`)]).toEqual([`xt-r5k2-checkout-flow`, `mt-r5k2a`]);
    // The second run id is long enough that the cut lands on the separator.
    for (const runId of [batchRunIdAt(1_700_000_000_000), `r${`z`.repeat(58)}`]) {
        const id = batchConversationId(FANNED, runId, `x`.repeat(200));
        expect(id.startsWith(`${batchRunPrefix(FANNED)}${runId}`)).toBe(true);
        expect([id.endsWith(`-`), ConversationIdSchema.safeParse(id).success]).toEqual([false, true]);
    }
});

test(`a result is kept in its item's own directory, or beside the manifest where the run is the item`, () => {
    expect(batchResultPath(FANNED, `r5k2`, `checkout-flow`)).toBe(`${STATE_DIR}/records/artifacts/acceptance/r5k2/checkout-flow/result.json`);
    expect(batchResultPath(SINGLE, `r5k2a`)).toBe(`${STATE_DIR}/records/chores/runs/r5k2a/result.json`);
});

test(`a file an agent may still be writing reads as nothing until it is whole and fits`, () => {
    const shape = (value: Record<string, unknown>): unknown => (typeof value[`outcome`] === `string` ? value[`outcome`] : undefined);
    expect(parseBatchFile(`{"outcome":"acted"}`, shape)).toBe(`acted`);
    for (const text of [`{"outcome":`, `"acted"`, `null`, `{"summary":"x"}`]) {
        expect(parseBatchFile(text, shape)).toBeUndefined();
    }
});

test(`a turn is isolated and unattended, and names only what was picked for it`, () => {
    const turn = { prompt: `p`, title: `t`.repeat(200), conversationId: `mt-r5k2a`, role: `maintenance-chore` } as const;
    const body = batchTurnBody({ ...turn, pick: { provider: `claude` } });
    expect(body).toMatchObject({ isolated: true, unattended: true, agent: `claude` });
    // A key sent empty would be read as a choice.
    expect([`model`, `effort`].filter((key) => key in body)).toEqual([]);
    expect(`agent` in batchTurnBody(turn)).toBe(false);
});
