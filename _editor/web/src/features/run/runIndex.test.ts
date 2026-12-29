import type { AppJob, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import type { DockItem } from "./apps/nativeApps";
import { failedBadgeOf, goingBadgeOf, runBadgeOf } from "./runBadge";
import { installedIn, pointOf, type RunPlace, type RunScope, scopeOf, showOf } from "./runIndex";
import type { RunItem, RunState } from "./runLanes";
import { type RunRow, SANDBOX } from "./runRows";

// The Apps view's index: the installed programs a scope or a search leaves in each place, and the most urgent thing there.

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

const names = (places: readonly RunPlace[]): unknown[] => places.map(({ lane, dock }) => [lane.place, ...dock.map(({ name }) => name)]);

const PLACES = [
    place(SANDBOX, [item(`web`, `running`)], [item(`check`, `idle`, `Unit tests and lint`)], [program(`Firefox`, { running: true }), program(`GIMP`)]),
    place(`rog`, [item(`server`, `failed`), item(`client`, `starting`)], [], [program(`Figma`, { problem: `It would not open` })]),
    place(`omen`, []),
];

test(`the address spells a place as the apps contract does, and an unknown word is everything`, () => {
    const scopes: RunScope[] = [{ kind: `running` }, { kind: `needs` }, { kind: `place`, place: SANDBOX }, { kind: `place`, place: `rog` }];
    expect(scopes.map(showOf)).toEqual([`running`, `needs`, `sandbox`, `device:rog`]);
    expect(scopes.map((scope) => scopeOf(showOf(scope)))).toEqual(scopes);
    expect([scopeOf(undefined), scopeOf(`nonsense`)]).toEqual([{ kind: `all` }, { kind: `all` }]);
});

test.each<[string, RunScope, string, unknown[]]>([
    [`every place that has some`, { kind: `all` }, ``, [[SANDBOX, `Firefox`, `GIMP`], [`rog`, `Figma`]]],
    [`those open`, { kind: `running` }, ``, [[SANDBOX, `Firefox`]]],
    [`those that need somebody`, { kind: `needs` }, ``, [[`rog`, `Figma`]]],
    [`one place's`, { kind: `place`, place: `rog` }, ``, [[`rog`, `Figma`]]],
    [`none of a place that has none`, { kind: `place`, place: `omen` }, ``, []],
    // Typed words are a new question: they look through every place.
    [`a search, wherever the index stands`, { kind: `place`, place: `omen` }, `fi`, [[SANDBOX, `Firefox`], [`rog`, `Figma`]]],
])(`lists the installed programs: %s`, (_what, scope, query, listed) => {
    expect(names(installedIn(PLACES, scope, query))).toEqual(listed);
});

test(`every number is a part of the tile's`, () => {
    const lanes = [...PLACES.map(({ lane }) => lane), place(`z440`, [item(`site`, `running`), item(`feed`, `unknown`)]).lane];
    const chip = (badge: ReturnType<typeof runBadgeOf>) => [badge?.count, badge?.tone];
    expect([chip(failedBadgeOf(lanes)), chip(goingBadgeOf(lanes))]).toEqual([
        [1, `danger`],
        [4, `neutral`],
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
    expect(PLACES.map(pointOf)).toEqual([`success`, `danger`, undefined]);
    expect([pointOf({ dock: [program(`GIMP`, { running: true }), asking] }), pointOf({ dock: [asking, broken] })]).toEqual([`warning`, `danger`]);
});
