import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import type { TipRow } from "@intentic/ui";
import { formatClock, formatElapsed } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import type { TimeSpan } from "../../../models/conversations/transcript/rowTimes";
import { delegates as startsSubagent } from "./toolPresentation";

// Summary of a turn's tool-call run for its band on the spine (ChatTurnAsides.vue, ChatStepGroup.vue): how many
// top-level calls it made (a sub-agent's own calls count as the one delegation that spawned them), what kinds they were,
// and how it went. The band itself shows only the count; the kinds are what its hover card breaks that count into.

// What a call did, by consequence rather than by which tool it was. Declared in the order the card lists them: what
// changed the world first, what only looked at it last.
export const RUN_KINDS = [`subagents`, `edits`, `commands`, `web`, `searches`, `reads`, `other`] as const;
export type RunKind = (typeof RUN_KINDS)[number];

export interface ToolRun {
    readonly count: number;
    // Calls per kind, in RUN_KINDS order; kinds the run made no call of are left out.
    readonly kinds: readonly { readonly kind: RunKind; readonly count: number }[];
    // Calls that failed, so the card can say how many and the node can turn.
    readonly failed: number;
    readonly running: boolean;
}

// `nested` stands in for `children` on a transcript page, which counts a delegation's calls rather than carrying them; a
// delegation must read the same either way, or a reopened turn's card changes on its own. A spawned subagent's call
// counts as one too, though its calls live in its own conversation.
const delegates = (tool: TranscriptTool): boolean => startsSubagent(tool) || (tool.children?.length ?? 0) > 0 || (tool.nested ?? 0) > 0;

const writes = (tool: TranscriptTool): boolean =>
    tool.category === `edit` || tool.category === `delete` || tool.category === `move` || (tool.content ?? []).some((entry) => entry.type === `diff`);

// A shell call that carried a diff changed a file, whatever its category says; a browser tool is the web, whatever
// the backend filed it under.
const kindOf = (tool: TranscriptTool): RunKind => {
    if (delegates(tool)) {
        return `subagents`;
    }
    if (writes(tool)) {
        return `edits`;
    }
    if (tool.category === `fetch` || tool.name.toLowerCase().startsWith(`browser `)) {
        return `web`;
    }
    switch (tool.category) {
        case `execute`:
            return `commands`;
        case `search`:
            return `searches`;
        case `read`:
            return `reads`;
        default:
            return `other`;
    }
};

export const summarizeRun = (tools: readonly TranscriptTool[]): ToolRun | undefined => {
    if (tools.length === 0) {
        return undefined;
    }
    const counts = new Map<RunKind, number>();
    for (const tool of tools) {
        const kind = kindOf(tool);
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return {
        count: tools.length,
        kinds: RUN_KINDS.flatMap((kind) => {
            const count = counts.get(kind);
            return count === undefined ? [] : [{ kind, count }];
        }),
        failed: tools.filter((tool) => tool.status === `failed`).length,
        running: tools.some((tool) => tool.status === `pending` || tool.status === `in_progress`),
    };
};

// The most calls the band grows by, so a long run is a band, not a wall.
export const WASH_CAP = 16;

const KIND_LABELS = {
    subagents: () => t(`chat.chatTurnAsides.kindSubagents`),
    edits: () => t(`chat.chatTurnAsides.kindEdits`),
    commands: () => t(`chat.chatTurnAsides.kindCommands`),
    web: () => t(`chat.chatTurnAsides.kindWeb`),
    searches: () => t(`chat.chatTurnAsides.kindSearches`),
    reads: () => t(`chat.chatTurnAsides.kindReads`),
    other: () => t(`chat.chatTurnAsides.kindOther`),
} satisfies Record<RunKind, () => string>;

/** When a stretch of steps ran and how long it took, as a line of its band's hover card; none for steps nobody timed. */
export const spanRows = (span: TimeSpan | undefined): TipRow[] => {
    if (span === undefined) {
        return [];
    }
    const [from, to] = [formatClock(span.from), formatClock(span.to)];
    return [{ label: from === to ? from : `${from}–${to}`, value: formatElapsed((span.to - span.from) / 1000) }];
};

/** The run's count broken into what its calls did, for the band's hover card. */
export const kindRows = (run: ToolRun, maker: boolean): TipRow[] =>
    run.kinds.map(({ kind, count }) => ({
        label: kind === `subagents` && maker ? t(`chat.chatTurnAsides.kindSubagentsMaker`) : KIND_LABELS[kind](),
        value: count,
    }));
