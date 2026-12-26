import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { type LaneStage, laneOpen, laneWaits, sessionLane, workerLane } from "./homeLanes";

const task = (over: Partial<SubagentSession> = {}, linked: Partial<NonNullable<SubagentSession[`linked`]>> = {}): SubagentSession => ({
    id: `t`,
    kind: `linked`,
    conversationId: `home`,
    status: `running`,
    startedAt: 1,
    activityAt: 1,
    linked: { link: `contact:c`, sandbox: `shop`, sandboxId: `box-shop`, conversationId: `there`, ...linked },
    ...over,
});

test.each<[string, SubagentSession, LaneStage, boolean, boolean]>([
    [`not taken yet`, task({ status: `pending` }, { conversationId: `` }), `sent`, true, false],
    [`waiting for that sandbox's owner`, task({ status: `pending`, waits: { on: `owner`, sandbox: `shop` } }), `allow`, true, true],
    [`at work`, task(), `working`, true, false],
    [`asking`, task({ status: `blocked`, summary: `France or Canada?` }), `asks`, true, true],
    [`finished with its changes still out of that workspace`, task({ status: `completed` }, { landing: `waiting` }), `unlanded`, true, true],
    [`landed there`, task({ status: `completed` }, { landing: `landed` }), `landed`, false, false],
    [`finished with nothing changed`, task({ status: `completed` }), `done`, false, false],
    [`failed`, task({ status: `failed`, error: `no account` }), `failed`, false, false],
])(`a task in another sandbox, %s`, (_name, session, stage, open, waits) => {
    const lane = sessionLane(session);
    expect([lane.stage, laneOpen(lane), laneWaits(lane)]).toEqual([stage, open, waits]);
});

test(`a task says the question it waits on, the sandbox it is in and how many work on it there`, () => {
    expect(sessionLane(task({ status: `blocked`, summary: `France or Canada?` }, { workers: { working: 3, started: 5 } }))).toMatchObject({
        says: `France or Canada?`,
        sandbox: { id: `box-shop`, name: `shop` },
        conversationId: `there`,
        workers: 3,
    });
    expect(sessionLane(task({ status: `pending` }, { conversationId: `` })).conversationId).toBeUndefined();
});

test(`a subagent here reads by the home's ledger, and by its own card where the ledger only says it waits`, () => {
    const lane = (stage: Parameters<typeof workerLane>[1], status: Parameters<typeof workerLane>[0][`status`]) =>
        workerLane({ id: `w`, title: `Docs`, status }, stage, undefined, 1).stage;
    expect([lane(`testing`, `ready`), lane(`merged`, `landed`), lane(`waiting`, `awaiting`), lane(`waiting`, `error`), lane(`waiting`, `idle`)]).toEqual([
        `checking`,
        `applying`,
        `asks`,
        `failed`,
        `done`,
    ]);
});
