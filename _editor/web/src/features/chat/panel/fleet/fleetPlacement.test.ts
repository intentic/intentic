// Pins what the composer does with the fleet advice for a new chat (settings `offload.sessions`): which machine the strip
// offers, when an automatic placement moves the draft, and that neither one hops between machines or overrules a person.
import { adviceForSession, type FleetAdvice, type FleetMachine, type MachineLoad } from "@intentic/sandbox-contract/schemas/offload";
import { autoPlacement, offeredMachine, type StripFacts, stripView } from "./fleetPlacement";

const CALM: MachineLoad = {
    standing: `calm`,
    strain: [],
    cpus: 8,
    load: 0.1,
    memoryFreeMb: 20_000,
    memoryLimitMb: 32_768,
    agents: 0,
    slots: 6,
    headroom: 0.9,
};
const BUSY: MachineLoad = { ...CALM, standing: `busy`, strain: [`cpu`], load: 0.95, agents: 4, headroom: 0.05 };
const FULL: MachineLoad = { ...CALM, standing: `full`, strain: [`memory`] };

const machine = (runner: string, over: Partial<FleetMachine> = {}): FleetMachine => ({ runner, name: runner, online: true, load: CALM, ...over });
const asleep = (runner: string): FleetMachine => machine(runner, { online: false, unfit: `offline` });
/** Advice from a busy sandbox over these machines, suggesting one of them. */
const advice = (machines: readonly FleetMachine[], suggested: string | undefined, over: Partial<FleetAdvice> = {}): FleetAdvice => ({
    mode: `suggest`,
    here: BUSY,
    machines: [...machines],
    suggestion:
        suggested === undefined
            ? undefined
            : {
                  runner: suggested,
                  name: suggested,
              },
    ...over,
});
const OMEN = advice([machine(`omen`)], `omen`);
const UNTOUCHED = { by: undefined, dismissed: false, runner: undefined };

// The daemon's order can flip between two equals from one read to the next; the line on screen must not.
it.each<[string, FleetAdvice, string | undefined, string | undefined]>([
    [`the suggested one`, OMEN, undefined, `omen`],
    [`none while this machine is calm`, { ...OMEN, here: CALM, suggestion: undefined }, `omen`, undefined],
    [`none once the owner switched it off`, { ...OMEN, mode: `off` }, undefined, undefined],
    [`the one already offered while it is still a good answer`, advice([machine(`omen`), machine(`rig`)], `rig`), `omen`, `omen`],
    [`the next once that one fell asleep`, advice([asleep(`omen`), machine(`rig`)], `rig`), `omen`, `rig`],
    [`the next once that one filled up`, advice([machine(`omen`, { load: FULL }), machine(`rig`)], `rig`), `omen`, `rig`],
])(`offers a machine: %s`, (_name, read, offered, expected) => {
    expect(offeredMachine(read, offered)?.runner).toBe(expected);
});

// A draft that bounced back each time this machine dipped under a threshold would read as the app changing its mind.
it.each<[string, Partial<FleetAdvice>, Parameters<typeof autoPlacement>[1], ReturnType<typeof autoPlacement>]>([
    [`moves an untouched draft`, {}, UNTOUCHED, { runner: `omen` }],
    [`only in auto`, { mode: `suggest` }, UNTOUCHED, undefined],
    [`not one the person placed`, {}, { ...UNTOUCHED, by: `person` }, undefined],
    [`not one they kept here`, {}, { ...UNTOUCHED, dismissed: true }, undefined],
    [`not one already somewhere`, {}, { ...UNTOUCHED, runner: `rig` }, undefined],
    [
        `stays where it put it, even once here calms down`,
        { here: CALM, suggestion: undefined },
        { ...UNTOUCHED, by: `fleet`, runner: `omen` },
        undefined,
    ],
    [
        `follows a better machine`,
        advice([asleep(`omen`), machine(`rig`)], `rig`, { mode: `auto` }),
        { ...UNTOUCHED, by: `fleet`, runner: `omen` },
        { runner: `rig` },
    ],
    [
        `comes back here with nowhere to go`,
        advice([asleep(`omen`)], undefined, { mode: `auto` }),
        { ...UNTOUCHED, by: `fleet`, runner: `omen` },
        { runner: undefined },
    ],
])(`places a draft by itself: %s`, (_name, over, draft, expected) => {
    expect(autoPlacement({ ...OMEN, mode: `auto`, ...over }, draft)).toEqual(expected);
});

// (2026-11-29) Two drafts open while the machine was short of memory: the one whose model could not go to a runner said
// nothing. Whether the strip shows is the machines' read every draft shares; what this draft can do about it is its own.
describe(`the strip above a draft`, () => {
    const view = (fleet: FleetAdvice, over: Partial<StripFacts> = {}) => {
        const read = over.advice ?? fleet;
        return stripView({ advice: read, fleet, draft: UNTOUCHED, offered: offeredMachine(read, undefined), reclaim: false, ...over });
    };
    const AUTO: FleetAdvice = { ...OMEN, mode: `auto` };
    const TWO = advice([machine(`omen`), machine(`rig`)], `omen`, { others: [{ runner: `rig`, name: `rig` }] });
    const NOWHERE = advice([asleep(`omen`)], undefined);
    const omen = (unfit: string) => ({ runner: `omen`, name: `omen`, unfit, agents: 0 });
    const status = (unfit: string) => ({ kind: `status`, elsewhere: omen(unfit) });
    const OUTDATED = { outdated: [`omen`] };

    it.each<[string, FleetAdvice, Partial<StripFacts>, unknown]>([
        [`offers the machine to a draft that can start there`, OMEN, {}, { kind: `offer`, machine: machine(`omen`) }],
        [`tells one whose model cannot why it stays`, OMEN, { advice: adviceForSession(OMEN, { unfit: `credentials` }) }, status(`credentials`)],
        [`tells one whose privacy forbids it why it stays`, OMEN, { advice: adviceForSession(OMEN, { unfit: `privacy` }) }, status(`privacy`)],
        [`says nothing with nowhere to go`, NOWHERE, {}, undefined],
        [
            `says how it stands with nowhere to go where a press could free memory`,
            NOWHERE,
            { reclaim: true },
            { kind: `status`, elsewhere: undefined },
        ],
        [`says nothing while calm`, { ...OMEN, here: CALM, suggestion: undefined }, { reclaim: true }, undefined],
        [`says nothing switched off`, { ...OMEN, mode: `off` }, { reclaim: true }, undefined],
        [`is gone once waved away`, OMEN, { draft: { ...UNTOUCHED, dismissed: true } }, undefined],
        [`is gone once the person placed it`, OMEN, { draft: { ...UNTOUCHED, by: `person`, runner: `omen` } }, undefined],
        // cart-r4pe (2026-12-27): on Gemini, put on omen, and nothing said it could not go there.
        [
            `tells one put on a runner its model cannot reach that it starts here`,
            OMEN,
            { advice: adviceForSession(OMEN, { unfit: `credentials` }), draft: { ...UNTOUCHED, by: `person`, runner: `omen` } },
            { kind: `stays`, elsewhere: omen(`credentials`) },
        ],
        // 2026-12-27: said of Codex as if the model could never go there, with omen one release behind.
        [`names the runner whose build is too old for its model`, OMEN, { advice: adviceForSession(OMEN, OUTDATED) }, status(`outdated`)],
        [
            `tells one put on such a runner that it starts here`,
            OMEN,
            { advice: adviceForSession(OMEN, OUTDATED), draft: { ...UNTOUCHED, by: `person`, runner: `omen` } },
            { kind: `stays`, elsewhere: omen(`outdated`) },
        ],
        [
            `offers the next machine instead of such a runner`,
            TWO,
            { advice: adviceForSession(TWO, OUTDATED) },
            { kind: `offer`, machine: machine(`rig`) },
        ],
        [`offers again once the person took that placement back`, OMEN, { draft: { ...UNTOUCHED, by: `person` } }, { kind: `offer`, machine: machine(`omen`) }],
        [`in auto, says nothing of a move the person took back`, AUTO, { draft: { ...UNTOUCHED, by: `person` } }, undefined],
        [`names the move the fleet made`, OMEN, { draft: { ...UNTOUCHED, by: `fleet`, runner: `omen` } }, { kind: `moved`, runner: `omen` }],
        [`in auto, waits for the move`, AUTO, {}, undefined],
        [`in auto, still tells one that cannot go`, AUTO, { advice: adviceForSession(AUTO, { unfit: `credentials` }) }, status(`credentials`)],
    ])(`%s`, (_name, fleet, over, expected) => {
        expect(view(fleet, over)).toEqual(expected as ReturnType<typeof stripView>);
    });
});
