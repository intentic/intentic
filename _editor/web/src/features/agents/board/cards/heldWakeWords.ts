import { timeAgo } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";

// What a held wake's card says, for the board's own card and the one the Android app draws (native/nativeCards.ts).

// Each unit hands over before the number it would print stops being readable at a glance: a hold parked for three days
// read "runs itself in 4320m", which is a number to do arithmetic on rather than a wait to feel.
const runsItself = (at: number, now: number): string => {
    const seconds = Math.max(0, Math.round((at - now) / 1000));
    if (seconds < 120) {
        return t(`agents.heldWakeCard.runsInSeconds`, { seconds });
    }
    if (seconds < 2 * 3_600) {
        return t(`agents.heldWakeCard.runsInMinutes`, { minutes: Math.round(seconds / 60) });
    }
    return seconds < 2 * 86_400
        ? t(`agents.heldWakeCard.runsInHours`, { hours: Math.round(seconds / 3_600) })
        : t(`agents.heldWakeCard.runsInDays`, { days: Math.round(seconds / 86_400) });
};

export const heldTitle = ({ title, automationId }: AutomationApproval): string => title ?? automationId;

/** What it waits for, and since when. */
export const heldLine = ({ autoRunAt, createdAt }: AutomationApproval, now: number): string =>
    `${autoRunAt === undefined ? t(`agents.heldWakeCard.waiting`) : runsItself(autoRunAt, now)} · ${timeAgo(createdAt)}`;

/** First line of what fired: distinguishes two holds of the same automation, which otherwise share no payload. */
export const heldPayload = ({ payload }: AutomationApproval): string | undefined => payload?.split(`\n`, 1)[0];
