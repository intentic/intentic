import { ciDiskOver, ciDiskTrouble } from "../../push/notifications.js";
import type { PushSender } from "../../push/push.js";
import { OPERATORS } from "../../push/push-audience.js";
import type { CiDiskNotice } from "./ci-disk-watch.js";

// What the owner's devices are sent for each word of the CI disk watch, to the people who run the sandbox and wherever
// they are: it is rare, and nobody finds a filling drive by looking at the editor. Its end replaces it where it showed.
export const tellCiDisk = async (sender: Pick<PushSender, "notify" | "withdraw">, notice: CiDiskNotice, now: number): Promise<void> => {
    if (notice.kind === "trouble") {
        await sender.notify(ciDiskTrouble(notice.id, notice.trouble, notice.leftAlone, now), OPERATORS);
    } else {
        await sender.withdraw(ciDiskOver(notice.id, notice.drive, notice.freeBytes));
    }
};
