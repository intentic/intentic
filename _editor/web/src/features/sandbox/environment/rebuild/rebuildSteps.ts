import type { IconName } from "@intentic/ui";

/** One of the rebuild's two costs, as its confirmation and its hover card both list them. */
export interface RebuildStep {
    readonly icon: IconName;
    readonly label: string;
    readonly note: string;
    readonly takes: string;
}
