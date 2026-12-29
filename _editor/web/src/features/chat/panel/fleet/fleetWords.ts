import { type MemoryReclaimResult, reclaimCameTo } from "@intentic/sandbox-contract/schemas/metrics";
import type { MachineHost, MachineLoad, MachineStanding, MachineStrain } from "@intentic/sandbox-contract/schemas/offload";
import { formatBytes, type Tip } from "@intentic/ui";
import { formatFixed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { DraftUnfit, UnfitRunner } from "./fleetPlacement";
import { type RunnerSeat, type SeatHold, seatsVerdict } from "./runnerSeats";

// The words for the fleet advice (GET /offload/placement): how full a machine is, why, and why a session could not start
// on a runner. Kept apart from the components so each sentence is pinned without mounting anything; every key is
// spelled out once, since the catalog check finds a key only where it is written whole.

const STANDING = {
    calm: () => t(`chat.fleetAdvice.standingCalm`),
    busy: () => t(`chat.fleetAdvice.standingBusy`),
    full: () => t(`chat.fleetAdvice.standingFull`),
} as const satisfies Readonly<Record<MachineStanding, () => string>>;

const MB = 1_048_576;
const mb = (value: number): string => formatBytes(value * MB);
// A computer's memory as Task Manager shows it, gigabytes to one decimal at any size: "16.6 GB", where the compact
// rounding would say "17 GB" and the owner could not find the figure.
const gb = (valueMb: number): string => `${formatFixed(valueMb / 1024, 1)} GB`;
const gbOfBytes = (bytes: number): string => gb(bytes / MB);

const memoryFree = (load: MachineLoad): string | undefined => (load.memoryFreeMb === undefined ? undefined : mb(load.memoryFreeMb));

/* WHICH MEMORY IS SHORT, IN ONE GLANCE (2026-12-27). The strip names the computer and Windows' own Available, as Task
   Manager shows it; the WSL, reserve and sandbox figures belong in its hover, not in a paragraph over the composer.
   Where the sandbox's own budget is what is short, the line says "this sandbox". A host that says nothing (a Linux host,
   an agent older than the reading) gets the figure alone. Every line here, what a press came to included, is a few words
   joined by dots, so the strip's buttons stay on its row. */

// The computer under this machine, when it is the strongest reason the machine is not calm: memory leads the strains and
// the computer's room is what that memory came to.
const shortHost = (load: MachineLoad): MachineHost | undefined =>
    load.strain[0] === `memory` && load.host?.binding === true ? load.host : undefined;

const memoryPhrase = (load: MachineLoad, runner = false): string => {
    if (load.host?.binding === true) {
        return t(`chat.fleetAdvice.strainMemoryHost`, { available: gb(load.host.availableMb) });
    }
    const free = memoryFree(load);
    if (free === undefined) {
        return t(`chat.fleetAdvice.strainMemoryShort`);
    }
    return load.host === undefined || runner ? t(`chat.fleetAdvice.strainMemory`, { free }) : t(`chat.fleetAdvice.strainMemorySandbox`, { free });
};

// Matches CPU_FULL_LOAD in sandbox runners/fleet-advice.ts: CPU says "CPU full" only when full on CPU, not when merely busy.
const CPU_FULL_LOAD = 1.5;
const cpuPhrase = (load: MachineLoad): string =>
    load.standing === `full` && (load.strain[0] === `cpu` || load.load >= CPU_FULL_LOAD)
        ? t(`chat.fleetAdvice.strainCpu`)
        : t(`chat.fleetAdvice.strainCpuBusy`);

// A machine's refusal of disk work: its sentence without the stop, to sit between our dots.
const refusalWords = (refusal: string): string => refusal.replace(/\.$/u, ``);

// One strain in a few words, the figure that shows it where there is one.
const strainPhrase = (strain: MachineStrain, load: MachineLoad, runner = false): string => {
    switch (strain) {
        case `memory`:
            return memoryPhrase(load, runner);
        case `memory-stall`:
            return t(`chat.fleetAdvice.strainMemoryStall`);
        case `cpu`:
            return cpuPhrase(load);
        case `agents`:
            return t(`chat.fleetAdvice.strainAgents`, { count: load.agents }, load.agents);
        case `disk`:
            // The machine's own words where it refuses disk work (its host wants its disk back, or no room is left).
            if (load.diskRefusal !== undefined) {
                return refusalWords(load.diskRefusal);
            }
            return load.diskFreeMb === undefined
                ? t(`chat.fleetAdvice.strainDiskShort`)
                : t(`chat.fleetAdvice.strainDisk`, { free: mb(load.diskFreeMb) });
    }
};

// Why a machine is not calm: its strongest strain, and the second when there is one, since "memory and CPU" says more
// than either alone. Undefined for a calm machine, which has nothing to explain.
const strainWords = (load: MachineLoad, runner = false): string | undefined => {
    const [first, second] = load.strain;
    if (first === undefined) {
        return undefined;
    }
    return second === undefined
        ? strainPhrase(first, load, runner)
        : t(`chat.fleetAdvice.strainBoth`, { first: strainPhrase(first, load, runner), second: strainPhrase(second, load, runner) });
};

// The line under a machine in the placement menu: with room, how many agents of its slots and what memory is free; without,
// what it is short of, which the figures left the reader to work out.
export const loadLine = (load: MachineLoad, runner = false): string => {
    const why = load.standing === `calm` ? undefined : strainWords(load, runner);
    const free = memoryFree(load);
    return [
        STANDING[load.standing](),
        ...(why === undefined
            ? [
                  t(`chat.fleetAdvice.agentsOfSlots`, { agents: load.agents, slots: load.slots }, load.slots),
                  ...(free === undefined ? [] : [t(`chat.fleetAdvice.memoryFree`, { free })]),
              ]
            : [why]),
    ].join(` · `);
};

const HOLD = {
    offline: () => t(`chat.chatPlacementMenu.runnerOffline`),
    updating: () => t(`chat.runnerSeats.updating`),
    credentials: () => t(`chat.fleetAdvice.unfitCredentials`),
    // While agents run there an update would cut them, and the sandbox makes it by itself once they end (runner-updates.ts).
    outdated: ({ load }) => ((load?.agents ?? 0) > 0 ? t(`chat.runnerSeats.outdatedInUse`) : t(`chat.fleetAdvice.unfitOutdated`)),
    privacy: () => t(`chat.fleetAdvice.unfitPrivacy`),
    areas: () => t(`chat.fleetAdvice.unfitAreas`),
} as const satisfies Readonly<Record<SeatHold, (seat: RunnerSeat) => string>>;

// The line under a runner in the placement menu: why this chat cannot start there, else how full it is.
export const seatLine = (seat: RunnerSeat): string => {
    if (seat.hold !== undefined) {
        return HOLD[seat.hold](seat);
    }
    const { load, facts } = seat;
    const line =
        load !== undefined
            ? loadLine(load, true)
            : facts === undefined
              ? t(`chat.chatPlacementMenu.runnerReady`)
              : t(`chat.chatPlacementMenu.runnerLoad`, { cpus: facts.cpus, load: facts.load.toFixed(2) });
    return seat.behind ? `${line} · ${t(`chat.chatPlacementMenu.runnerOutdated`)}` : line;
};

// Why no runner has room, by the runner's name where there is only one. A reason of the chat's own is the same for any.
const NONE = {
    busy: (only) => (only === undefined ? t(`chat.runnerSeats.busyAll`) : t(`chat.runnerSeats.busyOne`, { runner: only })),
    offline: (only) => (only === undefined ? t(`chat.runnerSeats.offlineAll`) : t(`chat.runnerSeats.offlineOne`, { runner: only })),
    updating: (only) => (only === undefined ? t(`chat.runnerSeats.updatingAll`) : t(`chat.runnerSeats.updatingOne`, { runner: only })),
    outdated: (only) => (only === undefined ? t(`chat.runnerSeats.outdatedAll`) : t(`chat.runnerSeats.outdatedOne`, { runner: only })),
    credentials: () => t(`chat.fleetAdvice.unfitCredentialsShort`),
    privacy: () => t(`chat.fleetAdvice.unfitPrivacyShort`),
    areas: () => t(`chat.runnerSeats.areas`),
} as const satisfies Readonly<Record<SeatHold | `busy`, (only: string | undefined) => string>>;

// What the runners come to, on the menu's own row before the picker is opened; undefined with nothing to say of them.
export const seatsLine = (seats: readonly RunnerSeat[]): string | undefined => {
    const verdict = seatsVerdict(seats);
    switch (verdict?.kind) {
        case undefined:
            return undefined;
        case `room`: {
            const [first, ...more] = verdict.seats;
            return first !== undefined && more.length === 0
                ? t(`chat.runnerSeats.roomOne`, { runner: first.name })
                : t(`chat.runnerSeats.room`, { count: verdict.seats.length }, verdict.seats.length);
        }
        case `none`:
            return NONE[verdict.why](verdict.only?.name);
        case `mixed`:
            return t(`chat.runnerSeats.mixed`);
    }
};

// What the strip says of this machine while it is not calm, the same line above every draft: led by the computer under it
// when that is what is short. Its destination button already says where this draft can go; do not repeat that in prose.
export const statusLine = (here: MachineLoad): string => {
    const host = shortHost(here);
    if (host !== undefined) {
        return t(`chat.fleetAdvice.statusHost`, { host: host.name, available: gb(host.availableMb) });
    }
    const why = strainWords(here);
    return why === undefined ? t(`chat.fleetAdvice.statusPlain`) : t(`chat.fleetAdvice.status`, { why });
};

export const suggestLine = (here: MachineLoad): string => statusLine(here);

const DRAFT_UNFIT_SHORT = {
    credentials: () => t(`chat.fleetAdvice.unfitCredentialsShort`),
    // While agents run there an update would cut them, and the sandbox makes it by itself once they end (runner-updates.ts).
    outdated: ({ name: machine, agents }) =>
        agents > 0 ? t(`chat.fleetAdvice.unfitOutdatedInUse`, { machine }) : t(`chat.fleetAdvice.unfitOutdatedShort`, { machine }),
    privacy: () => t(`chat.fleetAdvice.unfitPrivacyShort`),
    areas: ({ name: machine }) => t(`chat.fleetAdvice.unfitAreasShort`, { machine }),
} as const satisfies Readonly<Record<DraftUnfit, (runner: UnfitRunner) => string>>;

// One compact, same-sized line: the machine's figures stay in its hover, not in a paragraph above the composer.
export const noRoomForThisLine = (elsewhere: UnfitRunner): string =>
    t(`chat.fleetAdvice.statusUnfit`, { why: DRAFT_UNFIT_SHORT[elsewhere.unfit](elsewhere) });

// A draft placed where its sign-in does not reach opens here instead; say that in the same compact form.
export const staysLine = (elsewhere: UnfitRunner): string => t(`chat.fleetAdvice.startsHere`, { why: DRAFT_UNFIT_SHORT[elsewhere.unfit](elsewhere) });

// The strip's sentence once the fleet placed the draft on another machine by itself (settings `offload.sessions: auto`).
export const movedLine = (here: MachineLoad, machine: string): string => {
    const host = shortHost(here);
    if (host !== undefined) {
        return t(`chat.fleetAdvice.movedHost`, { host: host.name, available: gb(host.availableMb), machine });
    }
    const why = strainWords(here);
    return why === undefined ? t(`chat.fleetAdvice.movedPlain`, { machine }) : t(`chat.fleetAdvice.moved`, { machine, why });
};

// The strip's hover where the computer under this machine says what memory it has: every figure the line is drawn from,
// the line it keeps for itself included, and the card that proposes a smaller WSL VM while one waits (`wslCard`).
export const hostTip = (here: MachineLoad, wslCard: boolean): Tip | undefined => {
    const { host } = here;
    if (host === undefined) {
        return undefined;
    }
    return {
        title: t(`chat.fleetAdvice.tipTitle`, { host: host.name }),
        rows: [
            { label: t(`chat.fleetAdvice.tipAvailable`), value: gb(host.availableMb) },
            { label: t(`chat.fleetAdvice.tipReserve`), value: gb(host.reserveMb) },
            ...(here.memoryFreeMb === undefined ? [] : [{ label: t(`chat.fleetAdvice.tipRoom`), value: gb(here.memoryFreeMb) }]),
            ...(host.vmMb === undefined ? [] : [{ label: t(`chat.fleetAdvice.tipVm`), value: gb(host.vmMb) }]),
            ...(host.vmUnusedMb === undefined ? [] : [{ label: t(`chat.fleetAdvice.tipVmUnused`), value: gb(host.vmUnusedMb) }]),
            ...(host.ownFreeMb === undefined ? [] : [{ label: t(`chat.fleetAdvice.tipSandbox`), value: gb(host.ownFreeMb) }]),
        ],
        note: wslCard ? t(`chat.fleetAdvice.tipWslCard`) : undefined,
    };
};

// Whether "Free memory" belongs on the strip: the computer under this sandbox is what is short, and a press would free
// some. Never while this sandbox stalls on memory itself: a daemon older than 2026-12-28 offers a press there and refuses it.
export const offersReclaim = (advice: { readonly here: MachineLoad; readonly reclaim?: boolean | undefined }): boolean =>
    advice.reclaim === true && advice.here.host?.binding === true && advice.here.strain.includes(`memory`) && !advice.here.strain.includes(`memory-stall`);

// What came of a press, said plainly: what Windows got back, that it got none of it, or that there was nothing to give.
// A refusal is the last of these and no more: the button was there, so why the daemon would not is never the answer.
export const reclaimWords = (result: MemoryReclaimResult): string => {
    const cameTo = reclaimCameTo(result);
    if (result.outcome === `refused` || cameTo === `nothing`) {
        return t(`chat.fleetAdvice.freedNothingGiven`);
    }
    const { host } = result;
    const given = gbOfBytes(result.givenBytes);
    if (host.afterBytes === undefined) {
        return t(`chat.fleetAdvice.freedUnanswered`, { given, host: host.name });
    }
    return cameTo === `unfelt`
        ? t(`chat.fleetAdvice.freedNothing`, { given })
        : t(`chat.fleetAdvice.freedGained`, { gained: gbOfBytes(host.afterBytes - host.beforeBytes), available: gbOfBytes(host.afterBytes) });
};
