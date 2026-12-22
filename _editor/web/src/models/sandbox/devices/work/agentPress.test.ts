// ONE PRESS OF AN AGENT VERB, PAST ITS CALL. What is pinned here is the part no component can hold: the run outlives its
// own call, and only the machine's word or a reading of it ends one.
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { Device } from "@intentic/sandbox-contract/schemas/devices";
import { sandboxScopeOf } from "../../../../client/sandbox/scope/sandboxScopeOf";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import { queryClient } from "../../../../lib/queryPersistence";
import { forgetOperations } from "../../../../workbench/operations/operations";
import { AGENT_RETURN_DEADLINE_MS, agentInFlight, agentReturned, agentRunOf, dismissAgentRun, pressAgent } from "./agentPress";
import { devicesWorking, machineCalling, machineWork } from "./deviceWork";

const before = activeSandboxId.value;
beforeEach(() => {
    jest.useFakeTimers();
    activeSandboxId.value = `sbx-1`;
});

afterEach(() => {
    // Whatever a case left waiting is let go of, so its reading watches nothing into the next.
    for (const device of [`rog`, `rog::wsl:Arch`]) {
        dismissAgentRun(device);
    }
    forgetOperations();
    queryClient.clear();
    jest.useRealTimers();
    activeSandboxId.value = before;
});

// One side of a PC, live, its agent serving the build on disk as process `pid`.
const side = (key: string, pid: number, installed = `1.321.0`): Device => ({
    key,
    label: key,
    hostId: key,
    online: true,
    report: {
        hostname: `rog`,
        os: `linux`,
        pairings: [],
        ports: [],
        agent: { running: true, pid, build: installed, installed, lastTickAt: Date.now() },
        capturedAt: Date.now(),
    },
});

const settle = (): Promise<void> => advanceTimersByTimeAsync(0);
/** A reading of this sandbox's machines, whoever asked for it. */
const read = async (devices: readonly Device[]): Promise<void> => {
    queryClient.setQueryData(sandboxScopeOf(`sbx-1`).key(`system.devices`), { devices });
    await settle();
};

const WAITING = `Updating. The new version shows here when its loop comes back.`;

// A press whose call answers as the case says: nothing (the usual end), the machine's sentence, or a refusal.
const update = (moved: readonly Device[]) => {
    const [door] = moved;
    if (door === undefined) {
        throw new Error(`a press goes through a door`);
    }
    const call = Promise.withResolvers<string | undefined>();
    let line: (text: string) => void = () => undefined;
    void pressAgent({
        machine: `rog`,
        what: `Updating a machine's agents on rog`,
        op: `upgrade`,
        door,
        moved,
        waiting: WAITING,
        call: (onLine) => {
            line = onLine;
            return call.promise;
        },
        refused: (error) => ({ notice: { tone: `danger`, title: error instanceof Error ? error.message : `` } }),
    });
    return {
        line: (text: string) => line(text),
        ended: async (said?: string) => {
            call.resolve(said);
            await settle();
        },
        refused: async (why: string) => {
            call.reject(new Error(why));
            await settle();
        },
    };
};

// THE BUG THIS EXISTS FOR: the update detaches on the machine and its call returns at once, which used to be the end of
// every mark while the agent was still a minute from coming back.
it(`keeps an agent update in flight past its call, until a reading shows a new process serving it`, async () => {
    const windows = side(`rog`, 100);
    const distro = side(`rog::wsl:Arch`, 200);
    const press = update([windows, distro]);
    press.line(`Started upgrade (pid 8123), detached from this connection.`);
    expect(agentInFlight(`rog`)).toBe(`upgrade`);
    expect(agentInFlight(`rog::wsl:Arch`)).toBe(`upgrade`);
    expect(machineCalling(`rog`)).toBe(true);
    expect(machineWork(`rog`)).toBe(`Updating its agent…`);
    expect(devicesWorking()).toBe(`Updating a machine's agents on rog`);

    await press.ended();
    expect(machineCalling(`rog`)).toBe(false);
    // Still in flight: the call ending was never the answer.
    expect(machineWork(`rog`)).toBe(`Waiting for its agent to come back…`);
    expect(devicesWorking()).toBe(`Updating a machine's agents on rog`);
    expect(agentInFlight(`rog`)).toBe(`upgrade`);
    expect(agentInFlight(`rog::wsl:Arch`)).toBe(`upgrade`);
    expect(agentRunOf(`rog`)).toEqual({
        op: `upgrade`,
        state: `waiting`,
        lines: [`Started upgrade (pid 8123), detached from this connection.`],
        said: undefined,
        waiting: WAITING,
        links: undefined,
        failure: undefined,
        startedAt: expect.any(Number),
        expired: false,
    });

    // The same processes answering: nothing has been replaced yet.
    await read([windows, distro]);
    expect(agentInFlight(`rog`)).toBe(`upgrade`);

    // The distro comes back first; the door's side still waits, and the run is still the machine's.
    await read([windows, side(`rog::wsl:Arch`, 201, `1.322.0`)]);
    expect(agentInFlight(`rog::wsl:Arch`)).toBeUndefined();
    expect(agentRunOf(`rog::wsl:Arch`)).toBeUndefined();
    expect(agentInFlight(`rog`)).toBe(`upgrade`);
    expect(devicesWorking()).toBe(`Updating a machine's agents on rog`);

    await read([side(`rog`, 101, `1.322.0`), side(`rog::wsl:Arch`, 201, `1.322.0`)]);
    expect(machineWork(`rog`)).toBeUndefined();
    expect(devicesWorking()).toBeUndefined();
    expect(agentInFlight(`rog`)).toBeUndefined();
    // The door keeps its answer for the page until it is put away.
    expect(agentRunOf(`rog`)?.state).toBe(`done`);
    dismissAgentRun(`rog`);
    expect(agentRunOf(`rog`)).toBeUndefined();
});

it(`ends every side's wait on the machine's own sentence, and on its refusal`, async () => {
    const answered = update([side(`rog`, 100), side(`rog::wsl:Arch`, 200)]);
    await answered.ended(`Upgraded the agent: 1.321.0 → 1.322.0.`);
    expect(machineWork(`rog`)).toBeUndefined();
    expect(agentRunOf(`rog`)).toMatchObject({ state: `done`, said: `Upgraded the agent: 1.321.0 → 1.322.0.` });
    expect(agentRunOf(`rog::wsl:Arch`)).toBeUndefined();

    const refused = update([side(`rog`, 100)]);
    await refused.refused(`That device wouldn't update its agent.`);
    expect(machineWork(`rog`)).toBeUndefined();
    expect(agentRunOf(`rog`)).toMatchObject({ state: `failed`, failure: { notice: { title: `That device wouldn't update its agent.` } } });
});

// A machine that never comes back is its state badge's to name, not a run every row keeps turning for.
it(`stops advertising a wait past its deadline, keeps the strip waiting, and still takes the agent back after`, async () => {
    await update([side(`rog`, 100)]).ended();
    await advanceTimersByTimeAsync(AGENT_RETURN_DEADLINE_MS + 1);
    expect(machineWork(`rog`)).toBeUndefined();
    expect(devicesWorking()).toBeUndefined();
    expect(agentInFlight(`rog`)).toBeUndefined();
    expect(agentRunOf(`rog`)).toMatchObject({ state: `waiting`, expired: true });
    await read([side(`rog`, 101)]);
    expect(agentRunOf(`rog`)?.state).toBe(`done`);
});

it(`gives an expired wait's place to the press that follows it`, async () => {
    await update([side(`rog`, 100)]).ended();
    await advanceTimersByTimeAsync(AGENT_RETURN_DEADLINE_MS + 1);
    const again = update([side(`rog`, 100)]);
    await settle();
    expect(agentRunOf(`rog`)).toMatchObject({ state: `running`, expired: false });
    await again.ended(`Already current.`);
    expect(agentRunOf(`rog`)).toMatchObject({ state: `done`, said: `Already current.` });
});

it(`never counts a dismissal against a call still open, and lets a wait go on one`, async () => {
    const press = update([side(`rog`, 100), side(`rog::wsl:Arch`, 200)]);
    dismissAgentRun(`rog`);
    expect(agentRunOf(`rog`)?.state).toBe(`running`);
    await press.ended();
    // The door's strip is put away; the other side goes on waiting for its own agent.
    dismissAgentRun(`rog`);
    expect(agentRunOf(`rog`)).toBeUndefined();
    expect(agentInFlight(`rog::wsl:Arch`)).toBe(`upgrade`);
    dismissAgentRun(`rog::wsl:Arch`);
    await settle();
    expect(devicesWorking()).toBeUndefined();
    expect(agentRunOf(`rog`)).toBeUndefined();
});

describe(`agentReturned`, () => {
    const asked = { pid: 100, installed: `1.321.0`, askedAt: Date.now() - 1_000 };

    it(`wants a different process, live and serving the build on disk`, () => {
        expect(agentReturned(side(`rog`, 100), asked)).toBe(false);
        expect(agentReturned(side(`rog`, 101), asked)).toBe(true);
        const asleep = { ...side(`rog`, 101), online: false };
        expect(agentReturned(asleep, asked)).toBe(false);
        const skewed = side(`rog`, 101, `1.322.0`);
        expect(agentReturned({ ...skewed, report: { ...skewed.report!, agent: { ...skewed.report!.agent, build: `1.321.0` } } }, asked)).toBe(false);
    });

    // An agent too old to stamp its pid: an install that moved answers, and failing that a reading taken after the press.
    it(`falls back to the install, then to when the reading was taken, where no pid was said`, () => {
        const unstamped = (installed: string, capturedAt: number): Device => {
            const device = side(`rog`, 0, installed);
            return { ...device, report: { ...device.report!, agent: { running: true, build: installed, installed }, capturedAt } };
        };
        expect(agentReturned(unstamped(`1.322.0`, asked.askedAt - 5_000), asked)).toBe(true);
        expect(agentReturned(unstamped(`1.321.0`, asked.askedAt - 5_000), asked)).toBe(false);
        expect(agentReturned(unstamped(`1.321.0`, asked.askedAt + 5_000), asked)).toBe(true);
    });

    // Changing the power settings replaces no process, so the same pid reading again after the press is the answer.
    it(`takes a later reading from the same process for an op that keeps it`, () => {
        const power = { ...asked, op: `power-stay-on` as const };
        const later = side(`rog`, 100);
        expect(agentReturned({ ...later, report: { ...later.report!, capturedAt: power.askedAt + 5_000 } }, power)).toBe(true);
        expect(agentReturned({ ...later, report: { ...later.report!, capturedAt: power.askedAt - 5_000 } }, power)).toBe(false);
    });
});
