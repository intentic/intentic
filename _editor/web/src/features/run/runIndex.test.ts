import type { AppJob, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import type { DockItem } from "./apps/nativeApps";
import { isQuiet, nowFirst, type RunPlace, type RunScope, scopeOf, showOf, tallyOf, viewOf } from "./runIndex";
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

test(`the page of every place opens on what runs or fell over anywhere, the most urgent first, and lists it nowhere else`, () => {
    const { now, places } = nowFirst(PLACES);
    expect(now.map(({ place: at, item: { row: app } }) => [at, app?.name])).toEqual([
        [`rog`, `server`],
        [`rog`, `client`],
        [SANDBOX, `web`],
    ]);
    expect(names(places)).toEqual([[SANDBOX, `Firefox`, `GIMP`, `check`], [`rog`], [`omen`]]);
    // A computer with nothing left is a line among those like it.
    expect(places.map(isQuiet)).toEqual([false, true, true]);
});

test(`the sandbox with nothing left to list has no card, and a page of one place keeps its own order`, () => {
    const busy = [place(SANDBOX, [item(`web`, `running`)]), place(`omen`, [], [item(`check`)])];
    expect(names(nowFirst(busy).places)).toEqual([[`omen`, `check`]]);
    const alone = busy.slice(0, 1);
    expect(nowFirst(alone)).toEqual({ now: [], places: alone });
});

test(`a place points at the most urgent thing on it: a failure, then a question, then what runs`, () => {
    expect(PLACES.map(tallyOf)).toEqual([
        { count: 4, tone: `success` },
        { count: 2, tone: `danger` },
        { count: 0, tone: undefined },
    ]);
    // SAFETY: a stub, only its phase is read here.
    const asking = program(`Steam`, { job: { phase: `waiting` } as AppJob });
    expect(tallyOf(place(`rog`, [item(`web`, `running`)], [], [asking])).tone).toBe(`warning`);
});
