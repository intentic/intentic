import { totalmem } from "node:os";
import type { MachineHardware } from "@intentic/sandbox-contract/schemas/hardware-needs";
import type { Services } from "../composition.js";
import { gpuDevice } from "./gpu/gpu-state.js";

const MB = 1_048_576;

/**
 * What this sandbox has to work with where it runs now: its own share of the computer, so a GPU it was not given and
 * memory above its limit are not its hardware. A GPU paused for the person at the computer is still one it has.
 */
export const hardwareHere = async (services: Pick<Services, "resources">): Promise<MachineHardware> => {
    // a budget that cannot read its files has no limit to say, so the machine's own size stands.
    const limit = (await services.resources.snapshot().catch(() => undefined))?.reading.limitBytes ?? 0;
    return { gpus: gpuDevice() === undefined ? 0 : 1, memoryMb: Math.round((limit > 0 ? limit : totalmem()) / MB), processor: process.arch };
};
