import { failedBadgeOf, goingBadgeOf } from "../runBadge";
import type { RunBlock, RunItem, RunLane, RunState } from "../runLanes";
import { type RunRow, SANDBOX } from "../runRows";
import { inPlace, type OwnApp, ownAppsOf, ownIn } from "./ownApps";

// The reader's own apps, once each: the lanes say what is on every place, an icon stands for the app on all of them.

const row = (name: string, description?: string): RunRow => ({
    key: name,
    name,
    description,
    found: undefined,
    sandboxId: undefined,
    sandbox: undefined,
    computers: true,
    device: undefined,
    job: false,
    isolated: false,
    command: undefined,
    build: undefined,
});
const item = (name: string, state: RunState = `idle`, description?: string): RunItem => ({
    key: `shop/${name}`,
    repo: `shop`,
    row: row(name, description),
    run: undefined,
    terminal: undefined,
    state,
});
// A program somebody started there that no run.json names.
const stranger = (id: string): RunItem => ({ key: `run:${id}`, repo: undefined, row: undefined, run: undefined, terminal: undefined, state: `running` });
const lane = (place: string, over: Partial<Pick<RunLane, `active` | `idle` | `elsewhere` | `block`>>): RunLane => ({
    place,
    device: undefined,
    block: undefined,
    active: [],
    idle: [],
    elsewhere: [],
    runnable: [],
    listError: undefined,
    ...over,
});
const asleep: RunBlock = `offline`;

const LANES = [
    lane(SANDBOX, { active: [item(`web`, `running`)], idle: [item(`check`, `idle`, `Unit tests and lint`)] }),
    lane(`omen`, { idle: [item(`desktop`), item(`tool`)] }),
    lane(`rog`, { active: [item(`desktop`, `running`), stranger(`p1`)], idle: [item(`tool`)], elsewhere: [item(`till`)] }),
    lane(`z440`, { active: [item(`tool`, `failed`), stranger(`p1`)], block: asleep, idle: [item(`till`)] }),
];
const drawn = (apps: readonly OwnApp[]): unknown[] => apps.map(({ key, spots }) => [key, ...spots.map(({ place, item: { state } }) => (state === `idle` ? place : `${place} ${state}`))]);

test(`an app is one icon however many machines it is on, and speaks for the most urgent of them`, () => {
    expect(drawn(ownAppsOf(LANES))).toEqual([
        [`shop/tool`, `z440 failed`, `omen`, `rog`],
        [`shop/web`, `${SANDBOX} running`],
        [`shop/desktop`, `rog running`, `omen`],
        // One nobody's file names is its own run: the same id on two computers is two programs.
        [`rog/run:p1`, `rog running`],
        [`z440/run:p1`, `z440 running`],
        [`shop/check`, SANDBOX],
        // Where its file puts it comes before a computer that merely could.
        [`shop/till`, `z440`, `rog`],
    ]);
});

test.each<[string, Parameters<typeof ownIn>[1], string, unknown[]]>([
    [
        `what runs, or is on its way`,
        { kind: `running` },
        ``,
        [
            [`shop/web`, `${SANDBOX} running`],
            [`shop/desktop`, `rog running`, `omen`],
            [`rog/run:p1`, `rog running`],
            [`z440/run:p1`, `z440 running`],
        ],
    ],
    [`what fell over`, { kind: `needs` }, ``, [[`shop/tool`, `z440 failed`, `omen`, `rog`]]],
    // On a computer's own page an app says what it does there, whatever it does elsewhere.
    [
        `everything one computer runs or could`,
        { kind: `place`, place: `omen` },
        ``,
        [
            [`shop/tool`, `omen`, `z440 failed`, `rog`],
            [`shop/desktop`, `omen`, `rog running`],
        ],
    ],
    // Typed words are a new question: by name, description and repository, whatever the index stands on.
    [`every word of a search, wherever the index stands`, { kind: `place`, place: `omen` }, ` LINT shop `, [[`shop/check`, SANDBOX]]],
])(`shows %s`, (_what, scope, query, shown) => {
    expect(drawn(ownIn(ownAppsOf(LANES), scope, query))).toEqual(shown);
});

test(`the numbers beside the page count what its icons say`, () => {
    const spots = ownAppsOf(LANES).flatMap((app) => app.spots.map((spot) => spot.item.state));
    expect([failedBadgeOf(LANES)?.count, goingBadgeOf(LANES)?.count]).toEqual([spots.filter((state) => state === `failed`).length, spots.filter((state) => state === `running`).length]);
});

test(`an app that starts keeps its place while a hand is on the page, and what is new comes last`, () => {
    const was = ownAppsOf([lane(SANDBOX, { idle: [item(`a`), item(`b`), item(`c`)] })]);
    const now = ownAppsOf([lane(SANDBOX, { active: [item(`c`, `running`), item(`d`, `running`)], idle: [item(`a`)] })]);
    expect(now.map(({ key }) => key)).toEqual([`shop/c`, `shop/d`, `shop/a`]);
    expect(inPlace(was, now).map(({ key }) => key)).toEqual([`shop/a`, `shop/c`, `shop/d`]);
});
