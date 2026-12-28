import type { DeviceRun, RepoRunTargets } from "@intentic/sandbox-contract/schemas/run-targets";
import { RunTargetsFileSchema, SANDBOX_JOB_DEVICE } from "@intentic/sandbox-contract/schemas/run-targets";
import { appTargets, runnerPortTarget } from "../../models/preview/previewModel";
import { hiddenActive, narrowLanes, type RunDevice, runLanesOf, runningCount } from "./runLanes";
import { isQuiet } from "./runIndex";
import { SANDBOX } from "./runRows";

// The Apps view's lanes: the sandbox and each computer, what runs on each whoever started it, and what could start there.

const declared = (repo: string, targets: unknown[]): RepoRunTargets => ({
    repo,
    path: `${repo}/.intentic/run.json`,
    targets: RunTargetsFileSchema.parse({ targets }).targets,
});

const SHOP = declared(`shop`, [
    { name: `web`, command: `pnpm dev` },
    { name: `desktop`, device: `omen`, artifact: `out/shop.exe` },
    { name: `tool`, artifact: `out/tool.exe` },
]);
const GAME = declared(`game`, [{ name: `server`, device: `rog`, artifact: `target/server.exe` }]);

type RunLaneInput = Parameters<typeof runLanesOf>[0];
type Lists = Record<string, ReturnType<RunLaneInput[`runsOn`]>>;

const ready = (id: string): RunDevice => ({ id, online: true, programs: true, allowed: true });

const asleep = (id: string): RunDevice => ({ ...ready(id), online: false });

const run = (over: Partial<DeviceRun> & Pick<DeviceRun, `device` | `id` | `name`>): DeviceRun => ({
    state: `running`,
    said: `running, pid 1`,
    startedAt: `2026-11-07T09:00:00.000Z`,
    ports: [],
    ...over,
});

const input = (over: Partial<RunLaneInput> & { lists?: Lists } = {}): RunLaneInput => ({
    repos: [
        { repo: `shop`, declared: SHOP, panel: undefined },
        { repo: `game`, declared: GAME, panel: undefined },
    ],
    live: [],
    devices: [ready(`rog`), ready(`omen`)],
    runsOn: (device) => over.lists?.[device],
    inScope: () => true,
    ...over,
});

const keys = (items: readonly { key: string }[]): string[] => items.map((item) => item.key);

test(`the sandbox leads, then every computer by name; a target its file names a computer for waits on that computer's lane`, () => {
    const lanes = runLanesOf(input());
    expect(lanes.map((lane) => lane.place)).toEqual([SANDBOX, `omen`, `rog`]);
    expect(keys(lanes[0]!.idle)).toEqual([`shop/web`]);
    // A target naming no computer waits on every one; each lane can still run any of them through its "Run…".
    expect(keys(lanes[1]!.idle)).toEqual([`shop/desktop`, `shop/tool`]);
    expect(keys(lanes[2]!.idle)).toEqual([`shop/tool`, `game/server`]);
    expect(lanes[2]!.runnable.map(({ row }) => row.name)).toEqual([`desktop`, `tool`, `server`]);
    // The ones set up for another computer are kept apart: the computer's own page lists them, the page of all does not.
    expect(keys(lanes[1]!.elsewhere)).toEqual([`game/server`]);
    expect(keys(lanes[2]!.elsewhere)).toEqual([`shop/desktop`]);
});

test(`what runs on a computer is that lane's, whichever computer its file names, and leaves the idle list`, () => {
    const lanes = runLanesOf(
        input({
            lists: {
                rog: { runs: [run({ device: `rog`, id: `d1`, name: `desktop`, repo: `shop` })], terminals: [] },
                omen: { runs: [], terminals: [{ repo: `shop`, target: `desktop`, session: `job-run-shop-desktop-omen` }] },
            },
        }),
    );
    const rog = lanes.find((lane) => lane.place === `rog`)!;
    const omen = lanes.find((lane) => lane.place === `omen`)!;
    expect(rog.active.map((item) => [item.key, item.state])).toEqual([[`shop/desktop`, `running`]]);
    // Still being built in its terminal on omen: starting, not idle.
    expect(omen.active.map((item) => [item.key, item.state])).toEqual([[`shop/desktop`, `starting`]]);
    expect(keys(omen.idle)).toEqual([`shop/tool`]);
    expect(runningCount(lanes)).toBe(1);
});

test(`a program no run.json names is listed by its own name, and a failure leads its lane`, () => {
    const lanes = runLanesOf(
        input({
            lists: {
                rog: {
                    runs: [
                        run({ device: `rog`, id: `x1`, name: `game-server.exe`, startedBy: `conversation c1` }),
                        run({ device: `rog`, id: `s1`, name: `server`, state: `ended`, said: `exited with code 101`, exitCode: 101 }),
                    ],
                    terminals: [],
                },
            },
        }),
    );
    const rog = lanes.find((lane) => lane.place === `rog`)!;
    expect(rog.active.map((item) => [item.key, item.state, item.repo])).toEqual([
        [`game/server`, `failed`, `game`],
        [`run:x1`, `running`, undefined],
    ]);
    // An ended run that exited cleanly is just something to start again.
    const clean = runLanesOf(
        input({ lists: { rog: { runs: [run({ device: `rog`, id: `s2`, name: `server`, state: `ended`, said: `exited`, exitCode: 0 })], terminals: [] } } }),
    );
    expect(keys(clean.find((lane) => lane.place === `rog`)!.idle)).toContain(`game/server`);
});

test(`a computer that cannot take a run keeps a lane while a target waits for it by name, its block named, after those that can`, () => {
    const off = (id: string): RunDevice => ({ ...ready(id), allowed: false });
    const lanes = runLanesOf(input({ devices: [asleep(`rog`), asleep(`z440`), off(`omen`), off(`box`), ready(`zed`)] }));
    expect(lanes.map((lane) => [lane.place, lane.block])).toEqual([
        [SANDBOX, undefined],
        [`zed`, undefined],
        // The shop's desktop names omen and game's server names rog, so both keep a lane; nothing names box or z440.
        [`omen`, `switchOff`],
        [`rog`, `offline`],
    ]);
});

test(`what the sandbox serves that no file names is an app of its own on the sandbox's lane, kept to the scope`, () => {
    const live = [
        ...appTargets(`shop`, [{ app: `web`, command: `pnpm dev`, running: true, healthy: true, installed: true }]),
        // A monorepo's `_apps/` instance no run.json names, stopped: it waits to be run like a declared one.
        ...appTargets(`site`, [{ app: `admin`, running: false, healthy: false, installed: true }]),
        // A port forwarded or left running for the person: running, belonging to no repository.
        runnerPortTarget(`rog`, 5173, `https://port.example`, `vite`),
    ];
    const lanes = runLanesOf(input({ repos: [{ repo: `shop`, declared: declared(`shop`, [{ name: `web`, command: `pnpm dev` }]), panel: undefined }], live }));
    const sandbox = lanes[0]!;
    expect(sandbox.active.map((item) => [item.key, item.state, item.row?.undeclared === true])).toEqual([
        [`shop/web`, `running`, false],
        [`port:rog:5173`, `running`, true],
    ]);
    expect(sandbox.idle.map((item) => [item.key, item.row?.name])).toEqual([[`app:site/admin`, `admin`]]);
    expect(runningCount(lanes)).toBe(2);
    // A project narrows them like any row: a port no repository is known for leaves, an app of another repository too.
    const scoped = runLanesOf(input({ repos: [], live, inScope: (repo) => repo === `site` }));
    expect(scoped[0]!.active).toEqual([]);
    expect(keys(scoped[0]!.idle)).toEqual([`app:site/admin`]);
});

test(`one repository picked: its rows and places, and programs no repository is known for; another's are counted as hidden`, () => {
    const lanes = runLanesOf(
        input({
            lists: {
                rog: { runs: [run({ device: `rog`, id: `g1`, name: `server`, repo: `game` }), run({ device: `rog`, id: `x1`, name: `stray` })], terminals: [] },
            },
        }),
    );
    const game = narrowLanes(lanes, `game`);
    expect(game.map((lane) => lane.place)).toEqual([`omen`, `rog`]);
    expect(keys(game.find((lane) => lane.place === `rog`)!.active)).toEqual([`game/server`, `run:x1`]);
    expect(hiddenActive(lanes, game)).toBe(0);
    // Picked on the other repository, the stray stays on screen and the game's server is said to be hidden.
    const shop = narrowLanes(lanes, `shop`);
    expect(keys(shop.find((lane) => lane.place === `rog`)!.active)).toEqual([`run:x1`]);
    expect(hiddenActive(lanes, shop)).toBe(1);
    expect(runningCount(lanes, `game`)).toBe(1);
    expect(runningCount(lanes)).toBe(2);
    // The open project's scope applies before: a program no repository is known for is shown only while none narrows.
    const scoped = runLanesOf(input({ inScope: (repo) => repo === `game`, lists: { rog: { runs: [run({ device: `rog`, id: `x1`, name: `stray` })], terminals: [] } } }));
    expect(keys(scoped.find((lane) => lane.place === `rog`)!.active)).toEqual([]);
    expect(scoped.map((lane) => lane.place)).toEqual([`omen`, `rog`]);
});

test(`a place with programs installed keeps its lane for its dock, whatever the repositories declare or which is picked`, () => {
    const docked = new Set([SANDBOX, `z440`]);
    const bare = input({ repos: [], devices: [ready(`omen`), asleep(`z440`)] });
    expect(runLanesOf(bare)).toEqual([]);
    expect(runLanesOf({ ...bare, docked }).map((lane) => lane.place)).toEqual([SANDBOX, `z440`]);
    const lanes = runLanesOf(input({ docked }));
    // Nothing of the game's runs in the sandbox.
    expect(narrowLanes(lanes, `game`).map((lane) => lane.place)).toEqual([`omen`, `rog`]);
    expect(narrowLanes(lanes, `game`, docked).map((lane) => lane.place)).toEqual([SANDBOX, `omen`, `rog`]);
});

test(`a job is on its computer's lane, asleep or not: at work, then what it came to, and no preview of its own in the sandbox`, () => {
    const jobs = declared(`os`, [{ name: `install`, command: `python3 install.py`, device: `rog` }]);
    const lanes = (list: Lists[string], devices = [asleep(`rog`)]) =>
        runLanesOf(input({ repos: [{ repo: `os`, declared: jobs, panel: undefined }], devices, lists: { rog: list } }));
    const ran = (over: Partial<DeviceRun>) => ({ runs: [run({ device: `rog`, id: `j1`, name: `install`, repo: `os`, ...over })], terminals: [] });
    const ended = (exitCode: number) => ran({ state: `ended`, said: `the last line`, exitCode });

    const [never, ...rest] = lanes(undefined);
    expect(rest).toEqual([]);
    expect([never!.place, never!.block, never!.idle.map((item) => [item.key, item.state])]).toEqual([`rog`, `offline`, [[`os/install`, `idle`]]]);
    expect(isQuiet({ lane: never!, dock: [] })).toBe(false);
    expect(narrowLanes([never!], `os`).map((lane) => lane.place)).toEqual([`rog`]);

    const [working] = lanes({ ...ran({}), terminals: [{ repo: `os`, target: `install`, session: `job-run-os-install-rog` }] });
    expect(working!.active.map((item) => [item.key, item.state, item.terminal?.session])).toEqual([[`os/install`, `running`, `job-run-os-install-rog`]]);
    expect(runningCount([working!])).toBe(1);

    // It ended well: at rest, with its result still on the row. It failed: with what needs somebody.
    const [done] = lanes(ended(0));
    expect([done!.active, done!.idle.map((item) => [item.state, item.run?.said])]).toEqual([[], [[`done`, `the last line`]]]);
    const [failed] = lanes(ended(1), [ready(`rog`)]);
    expect([failed!.active.map((item) => item.state), failed!.idle]).toEqual([[`failed`], []]);

    // Its computer is none this sandbox knows: with the sandbox's own, since no lane would have it.
    const [sandbox] = lanes(ended(1), []);
    expect([sandbox!.place, sandbox!.active.map((item) => [item.key, item.state])]).toEqual([SANDBOX, [[`os/install`, `failed`]]]);
});

test(`a job whose work is on no computer is on the sandbox's lane, whichever computers there are`, () => {
    const jobs = declared(`site`, [{ name: `publish`, command: `node publish.mjs`, device: SANDBOX_JOB_DEVICE }]);
    const ended = run({ device: SANDBOX_JOB_DEVICE, id: `j1`, name: `publish`, repo: `site`, state: `ended`, said: `published`, exitCode: 0 });
    const lanes = runLanesOf(
        input({ repos: [{ repo: `site`, declared: jobs, panel: undefined }], devices: [ready(`rog`)], lists: { [SANDBOX_JOB_DEVICE]: { runs: [ended], terminals: [] } } }),
    );
    expect(lanes.map((lane) => [lane.place, lane.idle.map((item) => [item.key, item.state, item.run?.said])])).toEqual([[SANDBOX, [[`site/publish`, `done`, `published`]]]]);
});
