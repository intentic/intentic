import type { IconName } from "@intentic/ui";

/** One box of a setting's drawing (HintLanes.vue): a thing, or what becomes of it. */
export interface LaneStep {
    readonly icon?: IconName;
    readonly text: string;
    /** `good` for the end a reader wants, `faded` for what is held back or left out. */
    readonly tone?: `good` | `faded`;
    /** A name written as it is typed: a branch, a file, a token. */
    readonly mono?: boolean;
}

/** One case, read left to right. Named where the boxes cannot say which case it is. */
export interface HintLane {
    readonly name?: string;
    /** Boxes that stand side by side, none leading to the next: the things a setting covers. */
    readonly apart?: boolean;
    readonly steps: readonly LaneStep[];
}
