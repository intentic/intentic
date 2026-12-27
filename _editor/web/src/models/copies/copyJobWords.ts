import type { CopyJob } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { formatBytes } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { jobGoing, jobView } from "./copyJob";

// THE WORDS FOR A WHOLE COPY, the same on its own page and on the row that opens it (parts/copies/CopyDoor.vue). Functions,
// since at import time no catalog is registered to read them from.

const NAMED = 3;

/** The first few by name and how many more: "Discord, Obsidian, Telegram and 4 more". */
export const someNames = (items: readonly { readonly label: string }[]): string => {
    const named = items
        .slice(0, NAMED)
        .map((item) => item.label)
        .join(`, `);
    const more = items.length - NAMED;
    return more > 0 ? t(`sandbox.copy.andMore`, { names: named, count: more }) : named;
};

export const jobTitle = (job: CopyJob): string =>
    jobGoing(job) ? t(`sandbox.copy.copyingFrom`, { name: job.from.name }) : t(`sandbox.copy.copiedFrom`, { name: job.from.name });

/** How much has travelled of how much, once that is known. */
export const travelledLine = ({ progress: { done, total } }: CopyJob): string | undefined =>
    total === undefined || total === 0 ? undefined : t(`sandbox.copy.travelled`, { done: formatBytes(done), total: formatBytes(total) });

/** What came of a copy that is over. */
export const endedLine = (job: CopyJob): string => {
    const view = jobView(job);
    const came = view.done.length + view.left.length;
    if (job.phase === `cancelled`) {
        return came === 0 ? t(`sandbox.copy.stoppedNone`) : t(`sandbox.copy.stopped`, { count: came }, came);
    }
    return came === 0 ? t(`sandbox.copy.cameNone`) : t(`sandbox.copy.came`, { count: came }, came);
};
