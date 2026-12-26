import type { CiFleet, CiFleetService, CiRunner, Device } from "./fleetTypes";
import { defaultLabels, fleetDevices, parseLabels, runnerPresses, runnerStatus, shownReads, suggestRunnerName } from "./runnerFleet";

const UP: CiFleetService = { running: true, installed: true, version: `1.300.0` };

const runner = (over: Partial<CiRunner> = {}): CiRunner => ({
    name: `z440-worker-1`,
    unit: `actions.runner.acme-shop.z440-worker-1.service`,
    dir: `/home/ci/actions-runner`,
    user: `ci`,
    light: false,
    state: `active`,
    busy: false,
    draining: false,
    ...over,
});

it(`asks only live connections whose agent lists runners, and draws those with something to show or say`, () => {
    const facts = (features: string[]): Device[`facts`] => ({
        os: `Linux`,
        arch: `x64`,
        shell: `/bin/bash`,
        home: `/home/ci`,
        roots: [`/home/ci`],
        features,
    });
    const devices: Device[] = [
        { key: `z440`, label: `z440`, hostId: `host-z440`, online: true, facts: facts([`stacks`, `ci-runners`]) },
        { key: `omen`, label: `omen`, hostId: `host-omen`, online: true, facts: facts([`stacks`]) },
        { key: `inwin`, label: `inwin`, hostId: `host-inwin`, online: false, facts: facts([`ci-runners`]) },
        { key: `laptop`, label: `laptop`, facts: facts([`ci-runners`]) },
    ];
    expect(fleetDevices(devices)).toEqual([{ id: `host-z440`, label: `z440` }]);

    const read = (id: string, over: Partial<CiFleet>) => ({
        device: { id, label: id },
        fleet: { service: UP, runners: [], cacheRoot: `/ci-cache`, caches: [], ...over },
    });
    const bare = { running: false, installed: false };
    const reads = [
        read(`runners`, { service: bare, runners: [runner()] }),
        read(`bare`, { service: bare }),
        read(`fresh`, {}),
        { device: { id: `off`, label: `off` }, error: `Run commands is off` },
    ];
    expect(shownReads(reads).map(({ device }) => device.id)).toEqual([`runners`, `fresh`, `off`]);
});

// What the fleet service would take for a runner as it stands: a press it would refuse is held back with a reason.
it.each<[string, Partial<CiRunner>, CiFleetService, string[], string[]]>([
    [`an idle one`, {}, UP, [`drain`, `remove`, `restart`, `stop`], []],
    [`a busy one`, { busy: true }, UP, [`drain`, `restart`], [`remove`, `stop`]],
    [`a draining one`, { draining: true }, UP, [`remove`, `stop`], [`drain`, `restart`]],
    [`a stopped one`, { state: `inactive` }, UP, [`remove`, `start`], []],
    [`a failed one`, { state: `failed` }, UP, [`remove`, `start`], []],
    [`one held down`, { held: `smoke` }, UP, [`remove`, `start`], []],
    [`one systemd lost`, { state: `not-installed` }, UP, [`remove`], []],
    [`any with the service down`, {}, { running: false, installed: true }, [], [`remove`]],
])(`the presses on %s`, (_, over, service, taken, held) => {
    const presses = Object.entries(runnerPresses(runner(over), service));
    expect(presses.flatMap(([which, press]) => (press.enabled ? [which] : [])).toSorted()).toEqual(taken);
    expect(presses.flatMap(([which, press]) => (press.reason === undefined ? [] : [which])).toSorted()).toEqual(held);
});

it(`reads a busy runner as running whatever systemd says, and a lost unit as failed`, () => {
    const status = (over: Partial<CiRunner>) => runnerStatus(runner(over));
    expect([status({ busy: true, state: `failed` }), status({}), status({ state: `inactive` }), status({ state: `not-installed` })]).toEqual([
        `running`,
        `success`,
        `canceled`,
        `failed`,
    ]);
});

it(`suggests one past the highest worker on the computer, and a light lane's label alone for a light one`, () => {
    const named = [`z440-worker-1`, `z440-worker-10`, `z440-worker-4`, `z440-light-1`].map((name) => runner({ name }));
    expect(suggestRunnerName({ id: `h`, label: `Z440 desk` }, named)).toBe(`z440-worker-11`);
    expect(suggestRunnerName({ id: `h`, label: `Z440 desk!` }, [])).toBe(`z440-desk-worker-1`);
    expect([defaultLabels(`z440-light-2`), defaultLabels(`z440-worker-2`)]).toEqual([`intentic-light`, `intentic,desktop`]);
    expect(parseLabels(` intentic, desktop ,,`)).toEqual([`intentic`, `desktop`]);
});
