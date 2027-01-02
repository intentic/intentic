import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { cardOf, type LiveTurn } from "../cards.js";
import { NO_PROGRESS, type Parked, type Progress, progressAfter } from "../progress.js";
import { createRun } from "../run.js";
import type { StoredConversation } from "../store.js";

const TODOS = 100;
const PARKED = 10;
const RENDERS = 200;

test(`cardOf computes activity, checklist and attention in a single pass over todos and parked asks`, () => {
    let fieldReads = 0;
    const todos = Array.from({ length: TODOS }, (_, index) => {
        const statusValue = index < 50 ? (`completed` as const) : index === TODOS - 1 ? (`in_progress` as const) : (`pending` as const);
        return {
            content: `Task ${index}`,
            get status() {
                fieldReads += 1;
                return statusValue;
            },
        };
    });
    const parkedMap = new Map<string, Parked>();
    for (let index = 0; index < PARKED; index += 1) {
        parkedMap.set(`req-${index}`, {
            get kind(): Parked[`kind`] {
                fieldReads += 1;
                return `permission`;
            },
            ask: `Run step ${index}`,
            ofCall: true,
        });
    }
    const baseProgress = progressAfter(NO_PROGRESS, {
        kind: `tool_call`,
        id: `t-1`,
        name: `Bash`,
        category: `execute`,
        status: `in_progress`,
        target: `pnpm test`,
    } satisfies AgentEvent);
    const progress: Progress = {
        ...baseProgress,
        parked: parkedMap,
        list: todos,
    };
    const record: StoredConversation = {
        v: 1,
        id: `otter-k7mq`,
        folder: `/work/project`,
        title: `Refactor`,
        provider: `claude`,
        status: `idle`,
        createdAt: 1_000,
        updatedAt: 2_000,
        turns: 3,
        toolUses: 12,
        rows: [],
    };
    const live: LiveTurn = {
        run: createRun(`run-1`, record.id, [], () => 5_000),
        progress,
        stopping: false,
        queue: [],
        queueRevision: 0,
    };

    fieldReads = 0;
    let lastCard = cardOf(record, live);
    for (let round = 1; round < RENDERS; round += 1) {
        lastCard = cardOf(record, live);
    }
    const measured = fieldReads;

    expect(lastCard.status).toBe(`awaiting`);
    expect(lastCard.attention).toEqual({
        plan: false,
        question: false,
        permission: true,
        capability: false,
        credential: false,
        conflict: false,
        need: false,
    });
    expect(lastCard.activity).toEqual({ tool: `Bash`, target: `pnpm test`, todo: `Task ${TODOS - 1}` });
    expect(lastCard.checklist).toEqual({ done: 50, total: TODOS, doing: 1 });
    expect(lastCard.permissionAsk).toEqual({ requestId: `req-0`, ask: `Run step 0` });

    const result = `status=${lastCard.status} done=${lastCard.checklist?.done ?? 0}/${lastCard.checklist?.total ?? 0} doing=${lastCard.checklist?.doing ?? 0} ask=${lastCard.permissionAsk?.requestId ?? ``}`;
    if (process.env[`INTENTIC_PERF_PROBE`]) {
        process.stdout.write(`PERF host-agents-card-progress ${measured} ${result}\n`);
    } else {
        expect(measured).toBeLessThanOrEqual(RENDERS * (TODOS + PARKED + 1));
    }
});
