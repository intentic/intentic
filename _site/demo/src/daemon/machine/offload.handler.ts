import type { FleetAdvice, FleetFit } from "@intentic/sandbox-contract/schemas/offload";
import { demoState } from "../../states";
import type { Doors } from "../doors";

// Where a new chat should start: the demo pairs no runner, so this machine is the only one, and it has room.
const FLEET = {
    mode: `suggest` as const,
    here: {
        standing: `calm` as const,
        strain: [],
        cpus: 8,
        load: 0.18,
        memoryFreeMb: 11_264,
        memoryLimitMb: 16_384,
        agents: 1,
        slots: 6,
        headroom: 0.83,
    },
    machines: [],
};

const BUSY: FleetAdvice = {
    mode: `suggest`,
    here: {
        standing: `busy`,
        strain: [`memory`, `cpu`],
        cpus: 16,
        load: 1.4,
        memoryFreeMb: 4_096,
        memoryLimitMb: 32_768,
        agents: 3,
        slots: 8,
        headroom: 0.12,
        host: {
            name: `rog`,
            availableMb: 7_270,
            totalMb: 32_768,
            reserveMb: 3_174,
            vmMb: 16_998,
            vmUnusedMb: 3_584,
            ownFreeMb: 10_752,
            binding: true,
        },
    },
    machines: [
        {
            runner: `omen`,
            name: `omen`,
            online: true,
            load: {
                standing: `calm`,
                strain: [],
                cpus: 16,
                load: 0.2,
                memoryFreeMb: 24_576,
                memoryLimitMb: 32_768,
                agents: 1,
                slots: 8,
                headroom: 0.8,
            },
        },
    ],
    suggestion: { runner: `omen`, name: `omen` },
    reclaim: true,
};

// The runner with room is one the Devices page lists, a release behind and with nothing running on it.
const BEHIND = { runner: `build-box`, name: `build-box` };
const OUTDATED: FleetAdvice = {
    ...BUSY,
    machines: BUSY.machines.map((machine) => ({ ...machine, ...BEHIND, load: { ...machine.load!, agents: 0 } })),
    suggestion: BEHIND,
};

const fleet = (): FleetAdvice => {
    const asked = demoState(`fleet`);
    return asked === undefined ? FLEET : asked === `outdated` ? OUTDATED : BUSY;
};

// The blocked fixture's model holds a credential that only this machine has.
const FITS: Readonly<Record<string, FleetFit>> = { blocked: { unfit: `credentials` }, outdated: { outdated: [BEHIND.runner] } };

// The kinds a fresh sandbox sorts heavy work into, so "Where heavy work runs" draws its rows; nothing ever ran on a
// runner in a recording, and sending a command to one needs a machine this demo does not have.
export const offloadDoors = {
    kinds: () => ({
        kinds: [
            { id: `repo-verify`, pattern: `\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?verify(:\\S+)?\\b` },
            { id: `typechecker`, pattern: `(?<![-.])\\b(tsc|tsgo|vue-tsc)\\b(?![-.])` },
            { id: `package-script`, pattern: `\\b(pnpm|npm|yarn|bun)\\b[^&|;]*\\b(test|typecheck|verify|check|build)\\b` },
        ],
    }),
    runs: () => ({ runs: [] }),
    placement: fleet,
    fleet,
    fit: () => FITS[demoState(`fleet`) ?? ``] ?? {},
} satisfies Doors<`offload`>;
