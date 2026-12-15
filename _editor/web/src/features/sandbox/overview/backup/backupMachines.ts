import type { InjectionKey } from "vue";
import type { MachineReading } from "../../placement/useMoveTo";

/** The fleet as this sandbox's backup warning reads it: useMachineRows by default, a fake in a suite that mounts the Overview. */
export const BACKUP_MACHINES: InjectionKey<MachineReading> = Symbol(`backup-machines`);
