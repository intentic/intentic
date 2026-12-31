import { demoDevices } from "../../fixture/devices";
import { DEMO_SANDBOX } from "../../world/account";
import { nameSecond } from "../../world/sandboxRegistry";
import type { Doors } from "../doors";

// NAMING THE COMPUTER THAT TAKES THE SANDBOX OVER (contracts/second-host.contract.ts): the steps between the two real ones
// take a few seconds, the second of them reading the backups.

const NAMING_MS = 1_500;

export const secondHostDoors = {
    name: async ({ to }) => {
        await new Promise((resolve) => setTimeout(resolve, NAMING_MS));
        const device = demoDevices(Date.now()).find((held) => held.hostId === to);
        if (device === undefined) {
            return { ok: false, message: `No computer is connected under ${to}.` };
        }
        nameSecond(DEMO_SANDBOX.id, device.label);
        return { ok: true, host: device.label, place: `/srv/backups`, backupAt: Date.now() - 7 * 3_600_000 };
    },
} satisfies Doors<`secondHost`>;
