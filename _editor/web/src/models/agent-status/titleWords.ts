import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";

// A session's title as a list draws it: its subject, and what about it. The whole sentence stays the title everywhere
// else (search, notifications, a hover, a screen reader, the rename field).
export interface TitleWords {
    readonly subject: string;
    readonly detail?: string;
    // What the detail is to the work: what a fix found broken, or what a removal takes out.
    readonly mark?: `broken` | `gone`;
}

const MARKS: Readonly<Record<string, TitleWords[`mark`]>> = { fix: `broken`, remove: `gone` };

/** The words `shown` is drawn as, while it is the session's own title: a stack's name, a kind or a draft's words are not. */
export const titleWords = (agent: Pick<AgentSummary, `title` | `titleShort` | `titleAction`> | undefined, shown: string): TitleWords | undefined => {
    const short = agent?.titleShort;
    if (short === undefined || agent?.title !== shown) {
        return undefined;
    }
    const mark = short.detail === undefined ? undefined : MARKS[agent.titleAction ?? ``];
    return { ...short, ...(mark === undefined ? {} : { mark }) };
};
