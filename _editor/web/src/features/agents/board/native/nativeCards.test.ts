import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { type BacklogItem, type BacklogSummary, deriveStanding } from "@intentic/sandbox-contract/schemas/backlogs";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { t } from "@intentic/ui/i18n";
import { bareCard, keepCards, nativeCardPressed } from "../../../../app/environments/nativeCardPresses";
import type { InboxRow } from "../../../inbox/inboxSources";
import type { AnsweredRow } from "../../../asks/answeredAsks";
import { aheadCard, backlogAskCard, backlogCard, heldCard, launchCard, owedCard, ROWS_TOLD, runCard, settledCard, waitCard } from "./nativeCards";

// Each card of the board that is no agent's, as the app is told of it: where it stands, its words, and which press does what.

const page = (card: string, row?: string): string => `/cards/${card}${row === undefined ? `` : `?row=${row}`}`;
const item = (id: string, over: Partial<BacklogItem> = {}): BacklogItem => ({ id, title: `Item ${id}`, at: 1, state: `waiting`, tries: 0, ...over });
const list = (over: Partial<BacklogSummary> = {}): BacklogSummary => {
    const base: Omit<BacklogSummary, `standing`> = {
    id: `videos`,
    title: `Videos`,
    batch: 5,
    order: `oldest`,
    pace: { kind: `off` },
    counts: { waiting: 100, working: 1, done: 3, nothing: 7, ask: 2 },
    groups: [],
    months: [],
    batchNow: [item(`a`, { state: `working` }), item(`b`, { state: `done` })],
    ...over,
};
    return { ...base, standing: over.standing ?? deriveStanding(base, Date.now()) };
};

it(`holds an automation's wake over the lane, its yes last, and carries each answer to what releases it`, () => {
    const release = jest.fn();
    const card = heldCard({ id: `h1`, automationId: `nightly`, title: `Nightly docs`, at: 0 } as unknown as AutomationApproval, 60_000, release, page);
    expect(card).toMatchObject({ id: `held:h1`, lane: `attention`, at: `over`, title: `Nightly docs`, path: `/cards/held:h1` });
    expect(card.presses?.map(({ id, main }) => [id, main])).toEqual([[`reject`, undefined], [`approve`, true]]);
    keepCards([card]);
    expect(nativeCardPressed(`held:h1`, `approve`)).toBe(true);
    expect(release).toHaveBeenCalledWith(`approve`);
    expect(JSON.stringify(bareCard(card))).not.toContain(`run`);
});

it(`draws a list under way by its batch, and one that waits by what it takes next, telling how many it left out`, () => {
    const under = backlogCard(list(), { words: `2 of 5`, underWay: true, next: [] }, page);
    expect(under).toMatchObject({ lane: `active`, at: `under`, end: `2 of 5`, mark: { spin: true }, rest: 0 });
    expect(under.rows?.map(({ title }) => title)).toEqual([`Item a`, `Item b`]);

    const next = Array.from({ length: ROWS_TOLD + 5 }, (_, at) => item(`n${at}`));
    const waits = backlogCard(list({ batchNow: [] }), { words: `at 02:00`, underWay: false, next }, page);
    expect([waits.at, waits.rows?.length, waits.beyond]).toEqual([`next`, ROWS_TOLD, 100 - ROWS_TOLD]);
});

it(`asks a list's questions one by one and all at once, and offers no answer to a reader who may not give one`, () => {
    const answer = jest.fn();
    const asks = [item(`a`, { state: `ask`, note: `Worth it?` }), item(`b`, { state: `ask` })];
    const card = backlogAskCard(list(), asks, answer, page);
    keepCards([card]);
    nativeCardPressed(`list-asks:videos`, `do`, `a`);
    nativeCardPressed(`list-asks:videos`, `leave`);
    expect(answer.mock.calls).toEqual([[[`a`], true], [[`a`, `b`], false]]);
    // One question has its yes and no on the card, not twice.
    expect(backlogAskCard(list(), asks.slice(0, 1), answer, page).rows?.[0]?.presses).toBeUndefined();
    const read = backlogAskCard(list(), asks, undefined, page);
    expect([read.presses, read.rows?.[0]?.presses]).toEqual([[], []]);
});

it(`tells every card that waits on the reader to light what is at its end, and no other`, () => {
    const rows = [{ key: `f1`, owner: `forge`, source: {}, finding: { id: `f1`, facet: `ci`, title: `Release v2 failed`, short: { subject: `Release v2`, detail: `failed in web` }, where: `web`, ref: `webstore publish`, move: `you`, severity: `danger`, since: 1 } } as unknown as InboxRow];
    const findings = { now: 1, inbox: `/ext/inbox`, pressed: () => ({ busy: false }), fix: () => undefined, finish: () => undefined };
    const found = owedCard(rows, findings, page);
    // What can wait is told shut, and as lit by nothing as the list that waits for its hour.
    const wait = waitCard(rows, findings, page);
    expect(wait).toMatchObject({ title: t(`inbox.move.wait`), rest: 0, end: found.end, rows: [{ path: `/cards/can-wait?row=f1` }] });
    expect([wait.loud, wait.mark.tone]).toEqual([undefined, undefined]);
    expect(found).toMatchObject({ title: t(`inbox.title`), end: t(`agents.batches.findingsCount`, { count: 1 }, 1), mark: { tone: `warning` } });
    // The row in the page's own words, with the short form beside the title for an app that draws it.
    expect(found.rows?.[0]).toMatchObject({ title: `Release v2 failed`, short: { subject: `Release v2`, detail: `failed in web` }, says: `webstore publish` });
    const held = heldCard({ id: `h1`, automationId: `nightly`, title: `Nightly docs`, at: 0 } as unknown as AutomationApproval, 1, () => undefined, page);
    const waiting = backlogCard(list(), { words: `08:00`, underWay: false, next: [] }, page);
    expect([found, held, backlogAskCard(list(), [], undefined, page), waiting].map(({ loud }) => loud)).toEqual([`warning`, `warning`, `warning`, undefined]);
});

it(`tells what came of a yes as a row of Up next and a shut card under Finished, each line leading to its own`, () => {
    const answered = (id: string, over: Partial<AnsweredRow[`ask`]> = {}) => ({ key: `posts:${id}`, icon: `send`, ask: { id, title: `Post ${id}`, ...over } }) as unknown as AnsweredRow;
    const ahead = aheadCard([answered(`a`, { says: `Next in line` }), answered(`b`, { at: 60_000 })], (at) => `at ${at}`, page);
    expect(ahead).toMatchObject({ lane: `active`, at: `next`, title: t(`agents.batches.aheadCount`, { count: 2 }, 2), end: `Next in line`, path: `/cards/ahead` });
    expect(ahead.rows?.map(({ end, path }) => [end, path])).toEqual([[`Next in line`, `/cards/ahead?row=posts:a`], [`at 60000`, `/cards/ahead?row=posts:b`]]);
    const done = settledCard([answered(`c`, { at: 0 }), answered(`d`)], 3_600_000, page);
    expect(done).toMatchObject({ lane: `finished`, at: `under`, title: t(`agents.activeGroups.settled`), end: `2`, rest: 0, path: `/cards/settled` });
    expect(done.rows?.map(({ end, path }) => [end !== undefined, path])).toEqual([[true, `/cards/settled?row=posts:c`], [false, `/cards/settled?row=posts:d`]]);
    expect([ahead.loud, done.loud]).toEqual([undefined, undefined]);
});

it(`keeps a run in the lane that says what it is doing, with Stop while it runs and Archive after`, () => {
    const run = { runId: `r1`, workflow: { name: `Release`, steps: [{ id: `s`, title: `Build` }] }, state: `running`, startedAt: 0, steps: [{ stepId: `s`, state: `running` }] } as unknown as WorkflowRun;
    const presses = { stop: jest.fn(), archive: jest.fn() };
    const of = (state: WorkflowRun[`state`], needsYou = false) => runCard({ ...run, state }, { needsYou, stopping: false, path: `/ext/workflows` }, presses);
    expect([of(`running`).lane, of(`running`, true).lane, of(`done`).lane]).toEqual([`active`, `attention`, `finished`]);
    expect([of(`running`).presses?.[0]?.id, of(`done`).presses?.[0]?.id]).toEqual([`stop`, `archive`]);
    expect(of(`running`, true)).toMatchObject({ end: t(`agents.workflowRunCard.needs`), note: `Build` });
});

it(`says why an agent did not start, which only a dismissal clears`, () => {
    const dismiss = jest.fn();
    const starting = { key: `k`, title: `Fix the build`, failure: undefined } as unknown as Parameters<typeof launchCard>[0];
    expect(launchCard(starting, dismiss)).toMatchObject({ mark: { spin: true }, says: t(`agents.launchCard.waiting`) });
    const failed = launchCard({ ...starting, failure: `No account.` }, dismiss);
    keepCards([failed]);
    expect([failed.failure, nativeCardPressed(`launch:k`, `dismiss`), dismiss.mock.calls.length]).toEqual([`No account.`, true, 1]);
});

it(`answers no press on a card, a line or a press gone since the app drew it`, () => {
    keepCards([]);
    expect(nativeCardPressed(`list:videos`, `do`)).toBe(false);
});
