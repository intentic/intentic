import type { AppJob, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import type { DockItem } from "./apps/nativeApps";
import { failedBadgeOf, goingBadgeOf, runBadgeOf } from "./runBadge";
import { isQuiet, nowFirst, pointOf, type RunPlace, type RunScope, scopeOf, showOf, viewOf } from "./runIndex";
import type { RunItem, RunState } from "./runLanes";
import { type RunRow, SANDBOX } from "./runRows";

// The Apps view's index: the places a scope or a search leaves, and the most urgent thing on each.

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
const place = (at: string, active: readonly RunItem[], idle: readonly RunItem[] = [], dock: readonly DockItem[] = []): RunPlace => ({
    lane: { place: at, device: undefined, block: undefined, active, idle, elsewhere: [], runnable: [], listError: undefined },
    dock,
});
const program = (name: string, over: Partial<DockItem> = {}): DockItem => ({
    key: name,
    name,
    mark: { color: `#123456` },
    listing: undefined,
    // SAFETY: a stub, only its presence is read here.
    app: {} as InstalledApp,
    job: undefined,
    running: false,
    problem: undefined,
    ...over,
});

const names = (places: readonly RunPlace[]): unknown[] =>
    places.map(({ lane, dock }) => [lane.place, ...dock.map(({ name }) => name), ...[...lane.active, ...lane.idle].map((entry) => entry.row?.name)]);

const PLACES = [
    place(SANDBOX, [item(`web`, `running`)], [item(`check`, `idle`, `Unit tests and lint`)], [program(`Firefox`, { running: true }), program(`GIMP`)]),
    place(`rog`, [item(`server`, `failed`), item(`client`, `starting`)]),
    place(`omen`, []),
];

test(`the address spells a place as the apps contract does, and an unknown word is everything`, () => {
    const scopes: RunScope[] = [{ kind: `running` }, { kind: `needs` }, { kind: `place`, place: SANDBOX }, { kind: `place`, place: `rog` }];
    expect(scopes.map(showOf)).toEqual([`running`, `needs`, `sandbox`, `device:rog`]);
    expect(scopes.map((scope) => scopeOf(showOf(scope)))).toEqual(scopes);
    expect([scopeOf(undefined), scopeOf(`nonsense`)]).toEqual([{ kind: `all` }, { kind: `all` }]);
});

test.each<[string, RunScope, string, unknown[]]>([
    [`what runs, or is on its way`, { kind: `running` }, ``, [[SANDBOX, `Firefox`, `web`], [`rog`, `client`]]],
    [`what needs somebody`, { kind: `needs` }, ``, [[`rog`, `server`]]],
    [`one place, empty or not`, { kind: `place`, place: `omen` }, ``, [[`omen`]]],
    // Typed words are a new question: they look through every place, by name, description and repository.
    [`a search, wherever the index stands`, { kind: `place`, place: `omen` }, `fire`, [[SANDBOX, `Firefox`]]],
    [`every word of a search`, { kind: `running` }, ` LINT shop `, [[SANDBOX, `check`]]],
])(`lists %s`, (_what, scope, query, listed) => {
    expect(names(viewOf(PLACES, scope, query))).toEqual(listed);
});

const led = (items: readonly { place: string; item: RunItem }[]): unknown[] => items.map(({ place: at, item: { row: app } }) => [at, app?.name]);

test(`the page opens on what fell over and what runs anywhere, and lists it nowhere else`, () => {
    const { needs, running, places } = nowFirst(PLACES, true);
    expect([led(needs), led(running)]).toEqual([
        [[`rog`, `server`]],
        [
            [`rog`, `client`],
            [SANDBOX, `web`],
        ],
    ]);
    expect(names(places)).toEqual([[SANDBOX, `Firefox`, `GIMP`, `check`], [`rog`], [`omen`]]);
    // A computer with nothing left is a line among those like it; on a page with no such lines it is not there.
    expect(places.map(isQuiet)).toEqual([false, true, true]);
    expect(names(nowFirst(PLACES, false).places)).toEqual([[SANDBOX, `Firefox`, `GIMP`, `check`]]);
    // The sandbox with nothing left to list has no card either way.
    expect(names(nowFirst([place(SANDBOX, [item(`web`, `running`)]), place(`omen`, [], [item(`check`)])], true).places)).toEqual([[`omen`, `check`]]);
});

test(`every number is a part of the tile's, and is how many rows it leads to`, () => {
    const lanes = [...PLACES.map(({ lane }) => lane), place(`z440`, [item(`site`, `running`), item(`feed`, `unknown`)]).lane];
    const chip = (badge: ReturnType<typeof runBadgeOf>) => [badge?.count, badge?.tone];
    const { needs, running } = nowFirst(
        lanes.map((lane) => ({ lane, dock: [] })),
        true,
    );
    expect([chip(failedBadgeOf(lanes)), chip(goingBadgeOf(lanes))]).toEqual([
        [needs.length, `danger`],
        [running.length, `neutral`],
    ]);
    // The tile leads with the failure; so does the place it is on, and the others say what runs there.
    expect(chip(runBadgeOf(lanes))).toEqual([1, `danger`]);
    expect(lanes.map((lane) => chip(runBadgeOf([lane])))).toEqual([
        [1, `neutral`],
        [1, `danger`],
        [undefined, undefined],
        [2, `neutral`],
    ]);
});

test(`a place's point is about its programs: one that failed, then one that asks, then one that is open`, () => {
    // SAFETY: a stub, only its phase is read here.
    const asking = program(`Steam`, { job: { phase: `waiting` } as AppJob });
    const broken = program(`Krita`, { problem: `It would not open` });
    expect(PLACES.map(pointOf)).toEqual([`success`, undefined, undefined]);
    expect([pointOf({ dock: [program(`GIMP`, { running: true }), asking] }), pointOf({ dock: [asking, broken] })]).toEqual([`warning`, `danger`]);
});
