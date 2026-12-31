import { backupsInOrder, backupTrouble } from "../../push/notifications.js";
import type { PushSender } from "../../push/push.js";
import { OPERATORS } from "../../push/push-audience.js";
import type { BackupCareNotice } from "./backup-care.js";

// What the owner's devices are sent for each word of the watch over this sandbox's backups (backup-care.ts), to the people
// who run it and wherever they are: a backup is looked at the day it is needed. Its end replaces it where it showed.
export const tellBackupCare = async (sender: Pick<PushSender, "notify" | "withdraw">, notice: BackupCareNotice, now: number): Promise<void> => {
    if (notice.kind === "trouble") {
        await sender.notify(backupTrouble(notice.id, notice.trouble, now), OPERATORS);
    } else {
        await sender.withdraw(backupsInOrder(notice.id));
    }
};
