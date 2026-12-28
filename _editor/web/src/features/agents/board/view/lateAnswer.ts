import { useLoadingReveal } from "@intentic/ui";
import type { useAgentFilter } from "../useAgentFilter";

// The magnifier turns only once an answer is late, counted from the last letter: asked again on every pause of the typing
// and answered in a blink, it spun and stopped on every word, which read as a board struggling with it.
const LATE_MS = 450;

/** Whether the board's filter keeps its reader waiting. */
export const useLateAnswer = ({ partial, query }: Pick<ReturnType<typeof useAgentFilter>, "query" | "partial">) =>
    useLoadingReveal(
        partial,
        query,
        () => 0,
        () => LATE_MS,
    );
