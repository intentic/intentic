import type { TranscriptRow, TranscriptTool } from "@intentic/sandbox-contract/events/transcript";

// A recorded conversation with the moments the daemon stamps on every row it folds (TranscriptFold's clock): the fixtures are
// written as what was said and done, and a time hand-written on each row would be the first thing to go stale. A row that
// states its own moment keeps it, and the rows after it go on from there.

const SECOND = 1000;
const MINUTE = 60 * SECOND;
// How long ago a conversation that states no moment at all ended.
const ENDED_AGO = 12 * MINUTE;
const LOADED_AT = Date.now();

const spans = (tool: TranscriptTool): number => {
    if (tool.startedAt !== undefined && tool.endedAt !== undefined) {
        return tool.endedAt - tool.startedAt;
    }
    return tool.category === `execute` ? 70 * SECOND : 3 * SECOND;
};
const THOUGHT = 8 * SECOND;
const SAID = 6 * SECOND;
const stepsMs = (row: TranscriptRow): number => (row.tools ?? []).reduce((ms, tool) => ms + spans(tool), row.thinking ? THOUGHT : 0);
const rowMs = (row: TranscriptRow): number => (row.role === `assistant` ? stepsMs(row) + SAID : 0);
const stampOf = (row: TranscriptRow): number | undefined => row.sentAt ?? row.openedAt;

const datedTools = (tools: readonly TranscriptTool[], from: number): TranscriptTool[] => {
    let clock = from;
    return tools.map((tool) => {
        const startedAt = clock;
        clock += spans(tool);
        return tool.status === `completed` || tool.status === `failed` ? { ...tool, startedAt, endedAt: clock } : { ...tool, startedAt };
    });
};

export const dated = (rows: readonly TranscriptRow[]): TranscriptRow[] => {
    const stamped = rows.findIndex((row) => stampOf(row) !== undefined);
    const lead = (stamped === -1 ? rows : rows.slice(0, stamped)).reduce((ms, row) => ms + rowMs(row), 0);
    let clock = (stamped === -1 ? LOADED_AT - ENDED_AGO : stampOf(rows[stamped]!)!) - lead;
    return rows.map((row) => {
        const at = stampOf(row) ?? clock;
        clock = at + rowMs(row);
        if (row.role === `user`) {
            return { ...row, sentAt: at };
        }
        const steps = row.role === `assistant` ? stepsMs(row) : 0;
        return {
            ...row,
            openedAt: at,
            ...(steps > 0 && row.saidAt === undefined ? { saidAt: at + steps } : {}),
            ...(row.tools === undefined ? {} : { tools: datedTools(row.tools, at + (row.thinking ? THOUGHT : 0)) }),
        };
    });
};
