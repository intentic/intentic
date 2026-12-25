import { AGENT_STALL_AFTER_MS, type Device } from "@intentic/sandbox-contract/schemas/devices";
import { deviceAgentPanel, machineAgent } from "./deviceAgent";
import { deviceRow, machineRow } from "../../../models/sandbox/devices/deviceRows";

// What a device's agent panel says and which of its two verbs it offers, judged against `NOW` as the reading's own clock.
const NOW = 1_700_000_000_000;

type Report = NonNullable<Device[`report`]>;
const agent = (build: string, installed = build, over: Partial<Report[`agent`]> = {}): Report[`agent`] => ({ running: true, lastTickAt: NOW, build, installed, ...over });
const FACTS: NonNullable<Device[`facts`]> = { os: `linux`, arch: `x64`, shell: `bash`, home: `/home/dev`, roots: [`/home/dev`] };
const device = (overrides: Partial<Device> = {}, held = agent(`1.2.0`)): Device => ({
    key: `rog`,
    label: `rog`,
    hostId: `host-rog`,
    online: true,
    report: { hostname: `rog`, os: `linux`, pairings: [], ports: [], agent: held, capturedAt: NOW },
    ...overrides,
});
const read = (from: Device, latest?: string) => {
    const panel = deviceAgentPanel(deviceRow(from, latest), latest, NOW);
    return { ops: panel?.actions.map((action) => action.op), state: panel?.state?.word, said: panel?.notes.map((note) => note.text), blocked: panel?.blocked?.text };
};

const BOTH: ReturnType<typeof read>[`ops`] = [`upgrade`, `restart`];
test.each<[string, Device, string | undefined, Partial<ReturnType<typeof read>>]>([
    [`current: nothing said, Restart alone`, device(), `1.2.0`, { ops: [`restart`], state: `running`, said: [] }],
    [`no release known here: no claim, and the device can check itself`, device(), undefined, { ops: BOTH, said: [] }],
    [`behind the registry`, device({}, agent(`1.1.0`)), `1.2.0`, { ops: BOTH, said: [`Agent 1.2.0 has been published; this device has 1.1.0.`] }],
    [`stopped, and still offered its restart`, device({}, agent(`1.2.0`, `1.2.0`, { running: false, lastTickAt: undefined })), `1.2.0`, { ops: [`restart`], state: `stopped` }],
    [`stalled: running, and its rounds stopped`, device({}, agent(`1.2.0`, `1.2.0`, { lastTickAt: NOW - AGENT_STALL_AFTER_MS - 1_000 })), `1.2.0`, { state: `stalled` }],
    // A restart closes the first and a download only the second, so neither hides the other.
    [
        `behind its own file, which is behind the registry`,
        device({}, agent(`1.1.0`, `1.2.0`)),
        `1.3.0`,
        { said: [`Serving 1.1.0, 1.2.0 installed — a restart picks it up.`, `Agent 1.3.0 has been published; this device has 1.2.0.`] },
    ],
    // Desktop sync carries folders and ports, never commands.
    [`enrolled for sync only`, device({ hostId: undefined, online: undefined }), undefined, { ops: [], blocked: `Enrolled for syncing only.` }],
    [`not answering`, device({ online: false }), undefined, { ops: [], blocked: undefined, said: [] }],
    // Both verbs end this machine's socket on purpose: a drop this young is the machine on its way back.
    [
        `dropped seconds ago`,
        device({ online: false, gap: `offline`, lastSeen: NOW - 3_000, report: undefined }),
        undefined,
        { ops: [], state: `reconnecting`, blocked: `Reconnecting — its buttons come back with it.` },
    ],
    [`dropped a minute ago`, device({ online: false, gap: `offline`, lastSeen: NOW - 60_000, report: undefined }), undefined, { ops: [], state: `not reported`, blocked: undefined }],
    // The owner's own maintenance rides no switch of the agents': an owner once had to turn "Run commands" on to update.
    [`"Run commands" off`, device({ gap: `scope-off`, report: undefined }), `1.2.0`, { ops: BOTH }],
    [`never reported, on an agent from before reports`, device({ gap: `unreported`, agentVersion: `1.0.0`, report: undefined }), `1.2.0`, { ops: BOTH, state: `not reported` }],
    [`driving an ic older than itself, in the agent's own sentence`, device({ facts: { ...FACTS, icOutOfDate: `ic is out of date` } }), `1.2.0`, { said: [`ic is out of date`] }],
])(`%s`, (_state, from, latest, expected) => {
    expect(read(from, latest)).toMatchObject(expected);
});

// The Windows side updates its distros first and itself last, so its door is where the machine's one press goes.
describe(`one computer with two sides`, () => {
    const windows = (installed = `1.2.0`, over: Partial<Device> = {}): Device => device({ hostId: `rog`, platform: `windows`, ...over }, agent(installed));
    const distro = (installed = `1.2.0`, over: Partial<Device> = {}): Device =>
        device({ key: `rog:wsl`, label: `rog::wsl:Arch`, hostId: `rog::wsl:Arch`, platform: `linux`, facts: { ...FACTS, os: `Arch Linux`, wsl: { distro: `Arch` } }, ...over }, agent(installed));
    const pc = (sides: readonly Device[], latest?: string) =>
        machineAgent(
            machineRow(
                sides.map((side) => deviceRow(side, latest)),
                { key: `rog`, label: `rog` },
            ),
            latest,
        );
    const asleep = { online: false, gap: `offline` } as const;

    test(`updates through its Windows side, through a distro when that cannot hear it, and nowhere when neither can`, () => {
        expect(pc([distro(), windows()]).door?.device.hostId).toBe(`rog`);
        expect(pc([distro(), windows(`1.2.0`, asleep)]).door?.device.hostId).toBe(`rog::wsl:Arch`);
        expect(pc([distro(`1.2.0`, asleep), windows(`1.2.0`, asleep)]).door).toBeUndefined();
    });

    test(`names each side's build when they disagree, and the published release once`, () => {
        expect(pc([distro(), windows()], `1.2.0`)).toMatchObject({ notes: [], updateNeeded: false });
        const split = pc([distro(`1.1.0`), windows()], `1.2.0`);
        expect(split.updateNeeded).toBe(true);
        expect(split.notes.map((note) => note.text)).toEqual([`Its sides run different agents: Arch Linux on WSL 1.1.0, Windows 1.2.0.`, `Agent 1.2.0 has been published.`]);
        expect(pc([distro(`1.1.0`), windows(`1.1.0`)], `1.2.0`).notes.map((note) => note.text)).toEqual([`Agent 1.2.0 has been published; this machine has 1.1.0.`]);
    });
});
