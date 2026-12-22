import type { AppJob, InstalledApp } from "@intentic/sandbox-contract/schemas/native-apps";
import type { DockItem } from "./apps/nativeApps";
import { countOf, isQuiet, type RunPlace, type RunScope, scopeOf, showOf, tallyOf, viewOf } from "./runIndex";
import type { RunItem, RunLane, RunState } from "./runLanes";
import { type RunRow, SANDBOX } from "./runRows";

// The Apps view's index: what each of its rows counts and points at, and the places a scope or a search leaves.

const row = (name: string, description?: string): RunRow => ({
    key: name,
    name,
    description,
    found: undefined,
    sandboxId: undefined,
    sandbox: undefined,
    computers: true,
    device: undefined,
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
const lane = (place: string, over: Partial<RunLane> = {}): RunLane => ({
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
// SAFETY: a stub, only its phase is read here.
const asking = { phase: `waiting` } as AppJob;
const at = (one: RunLane, dock: readonly DockItem[] = []): RunPlace => ({ lane: one, dock });

const names = (places: readonly RunPlace[]): unknown[] =>
    places.map((place) => [
        place.lane.place,
        ...place.dock.map(({ name }) => name),
        ...[...place.lane.active, ...place.lane.idle].map((entry) => entry.row?.name),
    ]);

const SANDBOX_PLACE = at(lane(SANDBOX, { active: [item(`web`, `running`)], idle: [item(`check`, `idle`, `Unit tests and lint`)] }), [
    program(`Firefox`, { running: true }),
    program(`GIMP`),
]);
const ROG = at(lane(`rog`, { active: [item(`server`, `failed`), item(`client`, `starting`)] }));
const OMEN = at(lane(`omen`, { elsewhere: [item(`server`)] }));
const PLACES = [SANDBOX_PLACE, ROG, OMEN];

test(`the address spells a place as the apps contract does, and an unknown word is everything`, () => {
    const scopes: RunScope[] = [{ kind: `running` }, { kind: `needs` }, { kind: `place`, place: SANDBOX }, { kind: `place`, place: `rog` }];
    expect(scopes.map(showOf)).toEqual([`running`, `needs`, `sandbox`, `device:rog`]);
    expect(scopes.map((scope) => scopeOf(showOf(scope)))).toEqual(scopes);
    expect(showOf({ kind: `all` })).toBeUndefined();
    expect([scopeOf(undefined), scopeOf(`nonsense`)]).toEqual([{ kind: `all` }, { kind: `all` }]);
});

test(`a place counts what pressing it lists, and points at the most urgent thing on it`, () => {
    expect(tallyOf(SANDBOX_PLACE)).toEqual({ count: 4, tone: `success` });
    // A failure outranks what runs beside it.
    expect(tallyOf(ROG)).toEqual({ count: 2, tone: `danger` });
    // Merely online is no point at all, and what is set up for another computer is not counted as this one's.
    expect(tallyOf(OMEN)).toEqual({ count: 0, tone: undefined });
    expect(tallyOf(at(lane(`rog`), [program(`Steam`, { job: asking }), program(`Discord`, { running: true })]))).toEqual({
        count: 2,
        tone: `warning`,
    });
    expect(tallyOf(at(lane(`rog`), [program(`ShareX`, { problem: `exit 2` })])).tone).toBe(`danger`);
    // Apps waiting for a computer that is asleep are its apps: its own page names them.
    expect(tallyOf(at(lane(`rog`, { block: `offline`, idle: [item(`server`)] })))).toEqual({ count: 1, tone: undefined });
    expect(countOf(PLACES)).toBe(6);
});

test(`what runs, what needs somebody and one place each leave the rest out`, () => {
    expect(names(viewOf(PLACES, { kind: `all` }, ``))).toEqual([[SANDBOX, `Firefox`, `GIMP`, `web`, `check`], [`rog`, `server`, `client`], [`omen`]]);
    expect(names(viewOf(PLACES, { kind: `running` }, ``))).toEqual([
        [SANDBOX, `Firefox`, `web`],
        [`rog`, `client`],
    ]);
    expect(names(viewOf(PLACES, { kind: `needs` }, ``))).toEqual([[`rog`, `server`]]);
    // A picked computer keeps what it could run for another one, which its page lists.
    expect(viewOf(PLACES, { kind: `place`, place: `omen` }, ``)).toEqual([OMEN]);
});

test(`a search looks through every place, whatever the index stands on, by name, description and repository`, () => {
    expect(names(viewOf(PLACES, { kind: `place`, place: `omen` }, `fire`))).toEqual([[SANDBOX, `Firefox`]]);
    expect(names(viewOf(PLACES, { kind: `all` }, ` LINT unit `))).toEqual([[SANDBOX, `check`]]);
    expect(names(viewOf(PLACES, { kind: `running` }, `shop s`))).toEqual([
        [SANDBOX, `web`, `check`],
        [`rog`, `server`, `client`],
    ]);
    expect(viewOf(PLACES, { kind: `all` }, `nothing by this name`)).toEqual([]);
    // One waiting for a computer that is asleep is found too: saying nobody's app matches would be untrue.
    expect(names(viewOf([at(lane(`mac`, { block: `offline`, idle: [item(`kiosk`)] }))], { kind: `all` }, `kiosk`))).toEqual([[`mac`, `kiosk`]]);
});

test(`a computer with nothing to list is a line; the sandbox, and one whose list could not be read, are not`, () => {
    expect(PLACES.map(isQuiet)).toEqual([false, false, true]);
    expect(isQuiet(at(lane(`rog`, { block: `offline`, idle: [item(`server`)] })))).toBe(true);
    expect(isQuiet(at(lane(`rog`, { listError: `no answer` })))).toBe(false);
    expect(isQuiet(at(lane(`rog`), [program(`Discord`)]))).toBe(false);
    expect(isQuiet(at(lane(SANDBOX)))).toBe(false);
});
