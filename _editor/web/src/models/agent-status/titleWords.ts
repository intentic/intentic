import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { t } from "@intentic/ui/i18n";

// A session's title as a list draws it: its subject, and what about it. The whole sentence stays the title everywhere
// else (search, notifications, a hover, a screen reader, the rename field).
export interface TitleWords {
    readonly subject: string;
    readonly detail?: string;
    // What the detail is to the work: what a fix found broken, or what a removal takes out.
    readonly mark?: `broken` | `gone`;
}

const MARKS: Readonly<Record<string, TitleWords[`mark`]>> = { fix: `broken`, remove: `gone` };

type Titled = Pick<AgentSummary, `id` | `title` | `titleShort` | `titleAction`> & Partial<Pick<AgentSummary, `home`>>;

/** The words a home's title is drawn as, unless its person renamed it: whose it is, which for `me`, the reader's email, is
 *  "your assistant" rather than their own name. */
export const homeWords = (agent: Titled | undefined, shown: string, me: string | undefined): TitleWords | undefined => {
    if (agent?.home !== true || agent.titleShort === undefined || agent.title !== shown) {
        return undefined;
    }
    const mine = me !== undefined && agent.id === homeConversationId(me);
    return { ...agent.titleShort, subject: t(`home.title`), ...(mine ? { detail: t(`agents.titleWords.yourAssistant`) } : {}) };
};

/** The words `shown` is drawn as, while it is the session's own title: a stack's name, a kind or a draft's words are not. */
export const titleWords = (agent: Titled | undefined, shown: string, me?: string): TitleWords | undefined => {
    const short = agent?.titleShort;
    if (short === undefined || agent?.title !== shown) {
        return undefined;
    }
    if (agent.home === true) {
        return homeWords(agent, shown, me);
    }
    const mark = short.detail === undefined ? undefined : MARKS[agent.titleAction ?? ``];
    return { ...short, ...(mark === undefined ? {} : { mark }) };
};
