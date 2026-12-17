import type { Tip } from "@intentic/ui";
import { formatFixed, formatPercent } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, type ComputedRef, inject } from "vue";
import { CARD_METRICS_KEY, cardMetricsOf, LIVE_METRICS_KEY, sessionHeavy } from "../../../models/sandbox/liveMetrics";
import { sessionTip } from "./sandboxFigures";

export interface SessionFigure {
    readonly short: string;
    readonly hint: Tip;
    readonly heavy: boolean;
    readonly subagents: boolean;
}

// The figure is as narrow as the card's stats row needs and no more precise than a glance reads: memory in gigabytes
// to one decimal ("0.3 GB", whole from ten up), CPU in whole percent ("0%"), a slash between them. The hover keeps the
// exact figures (MiB, a tenth of a percent).
const GIB = 1024 ** 3;
const gigabytes = (bytes: number): string => {
    const value = bytes / GIB;
    if (value >= 10) {
        return `${formatFixed(Math.round(value), 0)} GB`;
    }
    // A conversation holding a few megabytes reads as under the figure's step, never as holding nothing.
    return value < 0.05 ? `<${formatFixed(0.1, 1)} GB` : `${formatFixed(value, 1)} GB`;
};

// One card's share of the board's geek metrics (SessionMetrics draws it; a stack's card also names it in its disc's
// hover). Undefined unless the board provides a reading that names this card, which is also why a card never starts a
// read of its own. Strings and flags, so a reader redraws only when what it says changes.
export const useSessionFigure = (card: () => string): ComputedRef<SessionFigure | undefined> => {
    const t = useT();
    const metrics = inject(LIVE_METRICS_KEY, undefined);
    const cards = inject(CARD_METRICS_KEY, undefined);
    return computed(() => {
        const reading = metrics?.value;
        const session = reading === undefined ? undefined : cardMetricsOf(reading, cards?.value).usage.get(card());
        if (reading === undefined || session === undefined) {
            return undefined;
        }
        return {
            short: [gigabytes(session.memoryBytes), ...(session.cpuPercent === undefined ? [] : [formatPercent(session.cpuPercent, 0)])].join(`/`),
            hint: sessionTip(t, session),
            heavy: sessionHeavy(session.memoryBytes, reading.sandbox),
            subagents: session.subagents > 0,
        };
    });
};
