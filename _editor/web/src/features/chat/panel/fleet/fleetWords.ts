import type { MemoryReclaimRefusal, MemoryReclaimResult } from "@intentic/sandbox-contract/schemas/metrics";
import type { FleetUnfit, MachineHost, MachineLoad, MachineStanding, MachineStrain } from "@intentic/sandbox-contract/schemas/offload";
import { formatBytes, type Tip } from "@intentic/ui";
import { formatFixed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { DraftUnfit, UnfitRunner } from "./fleetPlacement";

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

const memoryPhrase = (load: MachineLoad): string => {
    if (load.host?.binding === true) {
        return t(`chat.fleetAdvice.strainMemoryHost`, { available: gb(load.host.availableMb) });
    }
    const free = memoryFree(load);
    if (free === undefined) {
        return t(`chat.fleetAdvice.strainMemoryShort`);
    }
    return load.host === undefined ? t(`chat.fleetAdvice.strainMemory`, { free }) : t(`chat.fleetAdvice.strainMemorySandbox`, { free });
};

// A machine's refusal of disk work: its sentence without the stop, to sit between our dots.
const refusalWords = (refusal: string): string => refusal.replace(/\.$/u, ``);

// One strain in a few words, the figure that shows it where there is one.
const strainPhrase = (strain: MachineStrain, load: MachineLoad): string => {
    switch (strain) {
        case `memory`:
            return memoryPhrase(load);
        case `memory-stall`:
            return t(`chat.fleetAdvice.strainMemoryStall`);
        case `cpu`:
            return t(`chat.fleetAdvice.strainCpu`);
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
const strainWords = (load: MachineLoad): string | undefined => {
    const [first, second] = load.strain;
    if (first === undefined) {
        return undefined;
    }
    return second === undefined
        ? strainPhrase(first, load)
        : t(`chat.fleetAdvice.strainBoth`, { first: strainPhrase(first, load), second: strainPhrase(second, load) });
};

// The line under a machine in the placement menu: how full, how many agents of its slots, what memory is free.
export const loadLine = (load: MachineLoad): string => {
    const free = memoryFree(load);
    return [
        STANDING[load.standing](),
        t(`chat.fleetAdvice.agentsOfSlots`, { agents: load.agents, slots: load.slots }, load.slots),
        ...(free === undefined ? [] : [t(`chat.fleetAdvice.memoryFree`, { free })]),
        ...(load.diskRefusal === undefined ? [] : [refusalWords(load.diskRefusal)]),
    ].join(` · `);
};

const UNFIT = {
    offline: () => t(`chat.chatPlacementMenu.runnerOffline`),
    unmeasured: () => t(`chat.fleetAdvice.unfitUnmeasured`),
    credentials: () => t(`chat.fleetAdvice.unfitCredentials`),
    outdated: () => t(`chat.fleetAdvice.unfitOutdated`),
    privacy: () => t(`chat.fleetAdvice.unfitPrivacy`),
    areas: () => t(`chat.fleetAdvice.unfitAreas`),
} as const satisfies Readonly<Record<FleetUnfit, () => string>>;
// Why a new session could not start on a runner now, said where the runner is listed.
export const unfitWords = (unfit: FleetUnfit): string => UNFIT[unfit]();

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

// Whether "Free memory" belongs on the strip: the computer under this sandbox is what is short, and a press could reclaim.
export const offersReclaim = (advice: { readonly here: MachineLoad; readonly reclaim?: boolean | undefined }): boolean =>
    advice.reclaim === true && advice.here.host?.binding === true && advice.here.strain.includes(`memory`);

// What Windows has to gain before it counts as having got something back: its Available moves by about this much from
// one second to the next with nothing pressed (measured on rog, 2026-11-26).
const GAINED_WORTH_BYTES = 100 * MB;
// What a sandbox has to let go of before it counts as having given anything.
const GIVEN_WORTH_BYTES = MB;

const REFUSED = {
    "no-host": () => t(`chat.fleetAdvice.freeRefusedNoHost`),
    unsupported: () => t(`chat.fleetAdvice.freeRefusedUnsupported`),
    stalling: () => t(`chat.fleetAdvice.freeRefusedStalling`),
    small: () => t(`chat.fleetAdvice.freeRefusedSmall`),
} as const satisfies Readonly<Record<MemoryReclaimRefusal, () => string>>;

// What came of a press, said plainly: what Windows got back, that it got none of it, or why nothing was tried.
export const reclaimWords = (result: MemoryReclaimResult): string => {
    if (result.outcome === `refused`) {
        return REFUSED[result.why]();
    }
    const { host } = result;
    if (result.givenBytes < GIVEN_WORTH_BYTES) {
        return t(`chat.fleetAdvice.freedNothingGiven`);
    }
    const given = gbOfBytes(result.givenBytes);
    if (host.afterBytes === undefined) {
        return t(`chat.fleetAdvice.freedUnanswered`, { given, host: host.name });
    }
    const gained = host.afterBytes - host.beforeBytes;
    return gained < GAINED_WORTH_BYTES
        ? t(`chat.fleetAdvice.freedNothing`, { given })
        : t(`chat.fleetAdvice.freedGained`, { gained: gbOfBytes(gained), available: gbOfBytes(host.afterBytes) });
};
