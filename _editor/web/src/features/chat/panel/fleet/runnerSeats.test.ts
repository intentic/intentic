// What each runner is to one chat, and what they come to together: every one is listed, and one that cannot take the chat
// says why, under its own name in the picker and in one line on the menu's row.
import { type RunnerSummary, RunnerSummarySchema } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { FleetMachine, FleetUnfit, MachineLoad } from "@intentic/sandbox-contract/schemas/offload";
import { seatLine, seatsLine } from "./fleetWords";
import { seatOf } from "./runnerSeats";

const LOAD: MachineLoad = { standing: `calm`, strain: [], cpus: 16, load: 0.2, memoryFreeMb: 24_576, agents: 1, slots: 8, headroom: 0.8 };
const CPU: MachineLoad = { ...LOAD, standing: `busy`, strain: [`cpu`], load: 1.2 };
const CPU_FULL: MachineLoad = { ...LOAD, standing: `full`, strain: [`cpu`], load: 1.8 };
const WINDOWS_HOST = { name: `omen`, availableMb: 3_174, totalMb: 32_410, reserveMb: 1_536, ownFreeMb: 14_336, binding: true };
const WINDOWS_SHORT: MachineLoad = { ...LOAD, standing: `busy`, strain: [`memory`], memoryFreeMb: 1_638, host: WINDOWS_HOST };
const RUNNER_OWN_SHORT: MachineLoad = { ...LOAD, standing: `full`, strain: [`memory`], memoryFreeMb: 512, host: { ...WINDOWS_HOST, availableMb: 16_384, binding: false } };
const SLOTS: MachineLoad = { ...LOAD, standing: `full`, strain: [`agents`], agents: 8 };

const listed = (id: string, over: Partial<RunnerSummary> = {}): RunnerSummary =>
    RunnerSummarySchema.parse({ id, online: true, parity: `current`, ...over });
const machine = (id: string, load: MachineLoad | undefined, unfit?: FleetUnfit): FleetMachine => ({
    runner: id,
    name: id,
    online: unfit !== `offline`,
    ...(load === undefined ? {} : { load }),
    ...(unfit === undefined ? {} : { unfit }),
});
const seat = (id: string, load: MachineLoad | undefined, unfit?: FleetUnfit) => seatOf(listed(id), machine(id, load, unfit), false);
const asleep = (id: string) => seatOf(listed(id, { online: false }), machine(id, undefined, `offline`), false);

it.each<[string, ReturnType<typeof seatOf>, boolean, string]>([
    [`with room`, seat(`omen`, LOAD), false, `Has room · 1 of 8 agent slots used · 24 GB free`],
    // Busy is the person's to choose all the same, told what it is short of.
    [`busy on CPU`, seat(`omen`, CPU), false, `Busy · high CPU`],
    [`full on CPU`, seat(`omen`, CPU_FULL), false, `Full · CPU full`],
    [`busy on Windows memory`, seat(`omen`, WINDOWS_SHORT), false, `Busy · 3.1 GB RAM free in Windows`],
    [`full on its own memory while Windows has room`, seat(`omen`, RUNNER_OWN_SHORT), false, `Full · 512 MB RAM free`],
    [`full`, seat(`omen`, SLOTS), false, `Full · 8 agents running`],
    [`asleep`, asleep(`omen`), true, `Offline — wake that machine to use it`],
    // Connected, and held from new work by the daemon while its update is under way.
    [`held for its update`, seat(`omen`, undefined, `offline`), true, `Updating, back in a few minutes`],
    [`updating from here`, seatOf(listed(`omen`, { online: false }), undefined, true), true, `Updating, back in a few minutes`],
    [`too old for the model`, seat(`omen`, { ...LOAD, agents: 0 }, `outdated`), true, `Needs an update for this model`],
    [`too old for the model, with agents on it`, seat(`omen`, LOAD, `outdated`), true, `Updates for this model once it's idle`],
    [`out of the sign-in's reach`, seat(`omen`, LOAD, `credentials`), true, `This model can't sign in there`],
    [`kept from it by the privacy shield`, seat(`omen`, LOAD, `privacy`), true, `The privacy shield keeps new sessions on this machine`],
    // It takes a turn: it only never said how big it is.
    [`never measured`, seat(`omen`, undefined, `unmeasured`), false, `Ready`],
    [
        `not read yet, on an older build`,
        seatOf(listed(`omen`, { parity: `outdated`, facts: { cpus: 8, memoryMb: 1, freeDiskMb: 1, load: 0.5 } }), undefined, false),
        false,
        `8 cores · load 0.50 · older build than this sandbox`,
    ],
])(`says how a runner stands to the chat: %s`, (_name, each, held, line) => {
    expect([each.hold !== undefined, seatLine(each)]).toEqual([held, line]);
});

it.each<[string, ReturnType<typeof seatOf>[], string | undefined]>([
    [`no runners`, [], undefined],
    [`one with room among others`, [seat(`omen`, CPU), seat(`marta`, LOAD), asleep(`old`)], `marta has room`],
    [`several with room`, [seat(`omen`, LOAD), seat(`marta`, LOAD), asleep(`old`)], `2 runners have room`],
    [`every one busy`, [seat(`omen`, CPU), seat(`marta`, SLOTS)], `All runners are busy`],
    [`the only one busy`, [seat(`omen`, CPU)], `omen is busy`],
    [`every one asleep`, [asleep(`omen`), asleep(`marta`)], `All runners are offline`],
    [`the only one asleep`, [asleep(`omen`)], `omen is offline`],
    [`the only one a build behind`, [seat(`omen`, LOAD, `outdated`)], `omen needs an update`],
    [`a reason each`, [seat(`omen`, CPU), asleep(`old`)], `No runner is free right now`],
    // The chat's own reason keeps it off a sleeping runner too, so waking that one would be no way on.
    [`a model that signs in here alone`, [seat(`omen`, LOAD, `credentials`), asleep(`old`)], `This sign-in only works here`],
    // Nothing is claimed of a runner nobody has measured.
    [`one not read yet`, [seatOf(listed(`omen`), undefined, false), asleep(`old`)], undefined],
])(`says what they come to in one line: %s`, (_name, seats, line) => {
    expect(seatsLine(seats)).toBe(line);
});
