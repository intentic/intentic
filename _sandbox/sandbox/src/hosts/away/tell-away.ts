import { computerAway, computerBack, computerLeft } from "../../push/notifications.js";
import type { PushSender } from "../../push/push.js";
import { OPERATORS } from "../../push/push-audience.js";
import type { AwayNotice } from "./computer-away.js";

// What the owner's devices are sent for each word of the away watch (computer-away.ts), to the people who run the
// sandbox. A computer that said it was uninstalled reaches them wherever they are: it is rare and it was somebody's act.
// One merely away is skipped on a device whose person is at a screen, where the attention row says it. Its return
// replaces whichever of them showed (PushSender.withdraw), and is sent nowhere they did not.
export const tellComputerAway = async (
    sender: Pick<PushSender, "notify" | "notifyIfAway" | "withdraw">,
    notice: AwayNotice,
    now: number,
): Promise<void> => {
    if (notice.kind === "left") {
        await sender.notify(computerLeft(notice.id, notice.left), OPERATORS);
    } else if (notice.kind === "away") {
        await sender.notifyIfAway(computerAway(notice.id, now - notice.since), OPERATORS);
    } else {
        await sender.withdraw(computerBack(notice.id));
    }
};
