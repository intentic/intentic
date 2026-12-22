import { type Device, machinesOf } from "@intentic/sandbox-contract/schemas/devices";
import { t } from "@intentic/ui/i18n";
import { activeSandboxId } from "../../../../app/storage/activeSandbox";
import type { MachineWork } from "../../../../workbench/operations/operationFacts";
import { operationsGoing, type RunGoing } from "../../../../workbench/operations/operations";

// WORK IN FLIGHT ON A MACHINE, WHEREVER THE READER IS. A device page is mounted while it is on screen and not a moment
// longer, and what it starts takes minutes. Every one of those runs is the operations ledger's, and says which machines
// it works on (operationFacts.ts `machines`): that is what the board's cards, the hub's Devices row, the Connections
// tile and the page itself read here, for the sandbox on screen. An agent's update outlives its own call, the answer
// being the agent coming back, and is a run until it does (agentPress.ts).

/** The machine a device is an environment of, by the key its board card goes by; the device's own key when it stands alone. */
export const machineKeyOf = (devices: readonly Device[], device: Device): string =>
    machinesOf(devices).find((machine) => machine.environments.some((side) => side.key === device.key))?.key ?? device.key;

type MachineRun = RunGoing & { readonly machines: MachineWork };
const onMachines = (run: RunGoing): run is MachineRun => run.machines !== undefined;
// The board, the hub's row and the rail's tile draw the machines of the sandbox on screen
const workHere = (): readonly MachineRun[] => operationsGoing(activeSandboxId.value).filter(onMachines);
const workOn = (machine: string): readonly MachineRun[] => workHere().filter((run) => run.machines.on.includes(machine));

// One run speaks for itself; several are counted rather than listed, as a hub row's are (hubWork.ts).
const spoken = (said: readonly string[]): string | undefined => {
    const [first] = said;
    return first === undefined ? undefined : said.length === 1 ? first : t(`sandbox.deviceWork.running`, { count: said.length });
};

/** What is moving on one machine, for its card's own line. */
export const machineWork = (machine: string): string | undefined => spoken(workOn(machine).map((run) => run.machines.doing));

/** The sandboxes something is being done to on one machine right now. */
export const sandboxesWorking = (machine: string): readonly string[] => [...new Set(workOn(machine).flatMap((run) => run.machines.sandboxes ?? []))];

/** Whether a call is open on this machine, from this page or one mounted before it: every button reads it as `disabled`. */
export const machineCalling = (machine: string): boolean => workOn(machine).some((run) => run.machines.returning !== true);

/** Everything in flight on this sandbox's machines, for the Devices row and tile: the run's words, or a count. */
export const devicesWorking = (): string | undefined => spoken(workHere().map((run) => run.what));
