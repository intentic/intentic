import type { InboxFinding } from "@intentic/extension-api";
import { latestFixAttempt } from "@intentic/sandbox-contract/ids/conversation-ids";
import { type FixStance, fixStance } from "@intentic/sandbox-contract/state/fix-stance";
import { fixStanceWords } from "@intentic/ui";
import { computed } from "vue";
import { launches } from "../../models/fleet/launches/agentLaunches";
import { registry } from "../../models/fleet/useAgents-registry";
import { type InboxRow, inboxRowsOf, inboxSources } from "./inboxSources";

/* WHO IS ON A FINDING IS THE ROSTER'S TO SAY (2026-12-31). A source hands over its finding with the agent its last read
   found, and it reads once a minute: a deploy that failed stood in Attention, its Fix press on offer again, for a minute
   after its agent had started, beside that agent's own card. The app hears the roster as it changes, so an agent that
   starts takes its finding off the reader at once, in every window. What an agent came to stays its source's to say. */

/** An agent in play on something: at work, or standing still until the reader answers. */
interface InPlay {
    readonly id: string;
    readonly kind: FixStance["kind"];
    readonly said: FixStance["said"];
}

const atWork = ({ kind }: InPlay): boolean => kind === `working` || kind === `waiting`;

/** A finding with the agent that is on it now, where its source has yet to read of it. */
const withAgentNow = (finding: InboxFinding, inPlay: readonly InPlay[]): InboxFinding => {
    const { agent, startsAs, move, severity } = finding;
    const base = agent?.conversationId ?? startsAs;
    const on = base === undefined || move === `agent` ? undefined : latestFixAttempt(base, inPlay)?.agent;
    // One its source knows of and that is not at work left something only the source reads: a step, a commit it pushed.
    if (on === undefined || (agent !== undefined && !atWork(on))) {
        return finding;
    }
    return {
        ...finding,
        move: atWork(on) ? `agent` : `you`,
        severity: severity === `danger` ? `warning` : severity,
        agent: { conversationId: on.id, stance: on.kind, ...fixStanceWords({ said: on.said, label: ``, hint: `` }) },
        // Each said of the finding as it stood with nobody on it, or with its last agent done.
        owes: undefined,
        startsAs: undefined,
        outcome: undefined,
        clearing: undefined,
        fix: undefined,
        done: undefined,
    };
};

const same = (left: readonly InPlay[], right: readonly InPlay[]): boolean =>
    left.length === right.length && left.every(({ id, said }, at) => id === right[at]?.id && said === right[at].said);

// The roster is made anew about once a second, and who is in play is not: the same list stays the same for its readers.
const inPlay = computed<readonly InPlay[]>((previous) => {
    const listed = registry.value.flatMap((agent): InPlay[] => {
        const { ongoing, kind, said } = fixStance(agent);
        return ongoing ? [{ id: agent.id, kind, said }] : [];
    });
    const ids = new Set(listed.map(({ id }) => id));
    // A press the sandbox has answered, until the roster's next frame tells of its agent.
    const answered = launches.value.flatMap(({ conversationId }): InPlay[] =>
        conversationId === undefined || ids.has(conversationId) ? [] : [{ id: conversationId, kind: `working`, said: `working` }],
    );
    const next = [...listed, ...answered];
    return previous !== undefined && same(previous, next) ? previous : next;
});

/** Every source's findings as they stand now, in the Inbox's order. Reactive. */
export const inboxRows = (): InboxRow[] => inboxRowsOf(inboxSources(), (finding) => withAgentNow(finding, inPlay.value));
