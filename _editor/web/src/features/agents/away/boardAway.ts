import type { WhenAway } from "@intentic/sandbox-contract/schemas/when-away";
import type { Tip } from "@intentic/ui";
import { formatClock } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";

/**
 * What hovering the Agents board's moon says (BoardAway.vue), answering "what happens once I go?" before any press: how
 * long agents wait on the owner by themselves, or that they always do, and since when the owner has been leaving.
 */
export const awayTip = ({ carryOn, afterMinutes, leftAt }: WhenAway): Tip => {
    const wait = { label: t(`agents.boardAway.carryOn`), value: carryOn ? t(`agents.boardAway.after`, { minutes: afterMinutes }) : t(`agents.boardAway.off`) };
    return leftAt === undefined
        ? { title: t(`agents.boardAway.leave`), rows: [wait], note: t(`agents.boardAway.keepGoing`) }
        : { title: t(`agents.boardAway.left`), rows: [{ label: t(`agents.boardAway.since`), value: formatClock(leftAt) }, wait] };
};
