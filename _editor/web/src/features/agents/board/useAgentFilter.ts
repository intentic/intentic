import { indexOfTerm, type MatchSnippet, quoteOf, type Speaker, searchable, searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { useQuery } from "@tanstack/vue-query";
import { useSettled } from "@intentic/ui/async";
import { computed, type Ref, ref } from "vue";
import { boolPreference } from "@intentic/ui/preference";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { useChat } from "../../../models/conversations/run/useChat";
import { askedWords } from "../../../models/conversations/transcript/transcript";
import type { ChatSession } from "../../../models/conversations/run/useChat-sessions";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { useAgents } from "../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { handleOf, type IdMatch, idMatchOf } from "./idMatch";
import { kindTitle } from "../../../models/fleet/board/childLook";
import { stackTitleOf } from "../../../models/agent-status/extensionRuns";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { modelLabelFor } from "../../../models/providers/providerCatalog";
import { keepWithinSandbox, rpcKey } from "../../../lib/queryKeys";

// Filters the fleet by what was said, as a factory (not a singleton) so each surface owns its own query. Matches in two
// tiers, local per keystroke over open transcripts and titles, debounced daemon for the rest, merged as a union so
// refining a query never empties the board. Match case is shared across every surface since it's a reading habit, not a
// per-search setting; minimum two characters besides spaces, matching the daemon's own floor. Spaces are never trimmed:
// " ui " asks for the word, and the tiers read it by one rule (agent-search.ts).

// What an open conversation said, matchable without asking the daemon: both user and assistant text, folded (whitespace
// collapsed, lowercased unless case-sensitive) once here rather than per test, since the board asks about a card
// roughly seven times per render.
interface SpokenLine {
    // The line as a snippet quotes it: whitespace collapsed, trimmed.
    readonly text: string;
    // As the substring test reads it; the same string as `text` when the case rule is on.
    readonly folded: string;
    readonly speaker: Speaker;
}

const linesOf = (conversation: Conversation, caseSensitive: boolean): readonly SpokenLine[] =>
    conversation.transcript.messages.value.flatMap((message) => {
        const asked = askedWords(message);
        if (asked === undefined && message.role !== `assistant`) {
            return [];
        }
        const text = (asked ?? message.text).replace(/\s+/gu, ` `).trim();
        return [
            {
                text,
                folded: caseSensitive ? text : text.toLowerCase(),
                speaker: asked === undefined ? (`agent` as const) : (`user` as const),
            },
        ];
    });

// The user's own words win when both sides match, as the daemon's index does it: a query is typed from memory of one's
// own phrasing. Counted with the rest, so a card tells a conversation about the words from one that names them once.
const snippetFor = (lines: readonly SpokenLine[], needle: string, caseSensitive: boolean): MatchSnippet | undefined => {
    const hits = lines.filter((spoken) => indexOfTerm(spoken.folded, needle) !== -1);
    const quoted = hits.find((spoken) => spoken.speaker === `user`) ?? hits[0];
    return quoted === undefined ? undefined : { text: quoteOf(quoted.text, needle, caseSensitive), speaker: quoted.speaker, messages: hits.length };
};

// A match and its evidence; neither is present when the hit was the title, which the card already shows. `id` is set
// when the query named the agent's id (idMatch.ts), which outranks anything it also said: a pasted id is looking for
// that card, not for the conversations that mention it; or the model it runs on, the last thing asked and the one fact a
// found card would not otherwise say (AgentCard's `found`).
interface AgentHit {
    readonly snippet?: MatchSnippet;
    readonly id?: IdMatch;
    // Found only by its origin's name, which a review's or a test's title repeats (`repeats`).
    readonly echo?: true;
}

// Whether two answers for one card say the same thing, so the first object can keep standing for both.
const sameSnippet = (left: MatchSnippet | undefined, right: MatchSnippet | undefined): boolean =>
    left === right ||
    (left !== undefined && right !== undefined && left.text === right.text && left.speaker === right.speaker && left.messages === right.messages);
const sameId = (left: IdMatch | undefined, right: IdMatch | undefined): boolean =>
    left === right ||
    (left !== undefined && right !== undefined && left.text === right.text && left.mark === right.mark && left.exact === right.exact);
const sameHit = (left: AgentHit, right: AgentHit): boolean =>
    left.echo === right.echo && sameSnippet(left.snippet, right.snippet) && sameId(left.id, right.id);

// One card, addressed by box and id, never id alone: ids are minted per daemon and a wider board can hold two cards
// sharing one.
const cardKey = (agent: FleetAgent): string => `${agent.sandboxId ?? ``}/${agent.id}`;

// What a card says runs it, as the card names it (AgentCard's `model`), and the raw id as well, so either "opus" or the
// pasted id finds it. Falls back to the provider's name as the card does when no model is recorded.
const modelNamesOf = (agent: FleetAgent): readonly string[] =>
    agent.model === undefined ? [providerLabel(agent.provider)] : [modelLabelFor(agent.provider, agent.model), agent.model];

const modelMatchOf = (agent: FleetAgent, term: string, caseSensitive: boolean): IdMatch | undefined => {
    const name = modelNamesOf(agent).find((candidate) => indexOfTerm(caseSensitive ? candidate : candidate.toLowerCase(), term) !== -1);
    return name === undefined ? undefined : { text: name, mark: term.trim().toLowerCase(), exact: false, words: true };
};

// What one evaluation of the filter knows, read once per reactive change rather than per card.
interface HitInputs {
    readonly term: string;
    readonly caseSensitive: boolean;
    // The query read as a handle as well, undefined while it reads only as words.
    readonly named: ReturnType<typeof handleOf>;
    readonly lines: readonly SpokenLine[];
    readonly answered: AgentHit | undefined;
}

// One card's match, strongest evidence first: its id, its title, what this browser saw said, what the daemon found said,
// then its model. A title hit carries no evidence, since the card already shows it.
const hitFor = (agent: FleetAgent, inputs: HitInputs): AgentHit | undefined => {
    const { term, caseSensitive, named, answered } = inputs;
    const id = named === undefined ? undefined : idMatchOf(agent, named);
    if (id !== undefined) {
        return { id };
    }
    const names = (title: string | undefined): boolean => title !== undefined && indexOfTerm(caseSensitive ? title : title.toLowerCase(), term) !== -1;
    // "Code review: Draft the release notes" is about the release notes only as far as its origin is, so what it said
    // itself is the better evidence, and its title counts last.
    const kind = kindTitle(agent);
    const echo = names(agent.title) && kind !== undefined && !names(kind);
    if (names(agent.title) && !echo) {
        return {};
    }
    const local = snippetFor(inputs.lines, term, caseSensitive);
    if (local !== undefined) {
        // An open chat may hold only its last page, so the count is the fuller of the two.
        return { snippet: { ...local, messages: Math.max(local.messages ?? 0, answered?.snippet?.messages ?? 0) } };
    }
    if (echo) {
        return answered?.snippet === undefined ? { echo } : answered;
    }
    if (answered !== undefined) {
        return answered;
    }
    const model = modelMatchOf(agent, term, caseSensitive);
    return model === undefined ? undefined : { id: model };
};

const DEBOUNCE_MS = 150;

// The case rule, shared by every filter field and remembered across reloads and windows: the ref is the preference, so
// no caller has to save it.
const matchCase = boolPreference(`ui-fleet-filter-case`);

// The daemon's half of the filter: what it answered for the words as they settle, and whether that answer is whole.
const useDaemonTier = (needle: Readonly<Ref<string>>) => {
    const { reachable } = useSandbox();
    // The daemon tier's input, trailing the typed one so a keystroke burst becomes one request. Read off `needle`, not
    // `query`, so a doubled space doesn't spend a round trip.
    const settled = useSettled(needle, DEBOUNCE_MS);

    const enabled = computed(() => reachable.value && searchable(settled.value));

    // Flipping `Aa` re-asks at once rather than debouncing with the text, and rides in the key as well as the request,
    // since the same words under the other rule cache separately.
    const search = computed(() => ({ query: settled.value, ...(matchCase.value ? { caseSensitive: `true` } : {}) }));

    const fleetKey = computed(() => rpcKey(`agents.search`, search.value));
    const fleetSearch = useQuery({
        queryKey: fleetKey,
        queryFn: ({ signal }) => sandboxRpc.agents.search(search.value, { signal }),
        enabled,
        placeholderData: keepWithinSandbox(fleetKey),
    });

    // The never-carded conversations: sessions no agent entry owns. Fetched here rather than through useChat's
    // loadSessions, which writes the singleton History popover list a board query must not rewrite.
    const sessionKey = computed(() => rpcKey(`sessions.list`, search.value));
    const sessionSearch = useQuery({
        queryKey: sessionKey,
        queryFn: ({ signal }) => sandboxRpc.sessions.list(search.value, { signal }),
        enabled,
        placeholderData: keepWithinSandbox(sessionKey),
    });

    // The daemon's answer by agent id; empty while the query is too short or the answer is for an older one.
    const remote = computed<ReadonlyMap<string, AgentHit>>(() => {
        if (!enabled.value || settled.value !== needle.value) {
            return new Map();
        }
        return new Map(
            (fleetSearch.data.value?.matches ?? []).map((match) => [match.id, match.snippet === undefined ? {} : { snippet: match.snippet }]),
        );
    });

    // Whether the local+daemon merge is complete, distinct from whether a request is in flight: partial while the
    // daemon hasn't answered for the current query, or has answered but says its own index is still filling.
    const partial = computed(() => {
        if (!searchable(needle.value)) {
            return false;
        }
        if (settled.value !== needle.value || fleetSearch.isFetching.value || sessionSearch.isFetching.value) {
            return true;
        }
        return fleetSearch.data.value?.indexing === true;
    });

    // The never-carded sessions it found, only while the answer is for the words as typed.
    const sessions = computed<readonly ChatSession[]>(() => (settled.value === needle.value ? (sessionSearch.data.value?.sessions ?? []) : []));
    return { remote, sessions, partial };
};

// `jobLabel`: what an extension's job is called (extensionRuns.useJobLabel), which names the stack its runs are drawn as.
export function useAgentFilter(jobLabel: (job: string) => string | undefined) {
    const { archived } = useAgents();

    const query = ref(``);
    // Folded once to whatever case rule is in force, so every tier runs a substring test against a haystack folded the
    // same way. Whitespace runs fold to one space, as every searched line is folded; spaces at the ends stay.
    const needle = computed(() => (matchCase.value ? searchTermOf(query.value) : searchTermOf(query.value).toLowerCase()));
    const active = computed(() => searchable(needle.value));

    const { remote, sessions, partial } = useDaemonTier(needle);

    // What this browser can match, indexed once per change rather than re-read per card. Gated on `active` so an empty
    // box costs nothing and a streaming turn doesn't rebuild the index every frame.
    const localLines = computed<ReadonlyMap<string, readonly SpokenLine[]>>(() => {
        if (!active.value) {
            return new Map();
        }
        const caseSensitive = matchCase.value;
        return new Map(
            useChat().conversations.value.map((conversation) => [conversation.conversationId, linesOf(conversation, caseSensitive)]),
        );
    });

    // A hit's identity held across evaluations, since `snippetOf` feeds `v-memo`: a same-content object avoids
    // redrawing every matched card on every roster frame. Keyed by card, not by card-and-title.
    const held = new Map<string, AgentHit>();

    // A memoising closure re-minted on every reactive change (query, case rule, transcripts, daemon reply), since the
    // board tests every card in a lane several times per render. The title and the session id ride in the memo key, being
    // the inputs read lazily off the agent handed in that can change under the same card, and so does the model.
    const finder = computed(() => {
        const on = active.value;
        const term = needle.value;
        const caseSensitive = matchCase.value;
        const index = localLines.value;
        const answered = remote.value;
        const named = handleOf(query.value);
        const found = new Map<string, AgentHit | undefined>();
        return (agent: FleetAgent): AgentHit | undefined => {
            if (!on) {
                return undefined;
            }
            const card = cardKey(agent);
            const key = `${card}/${agent.sessionId ?? ``}/${agent.model ?? ``}/${agent.title ?? ``}`;
            if (found.has(key)) {
                return found.get(key);
            }
            const hit = hitFor(agent, { term, caseSensitive, named, lines: index.get(agent.id) ?? [], answered: answered.get(agent.id) });
            const previous = hit === undefined ? undefined : held.get(card);
            const reported = previous !== undefined && hit !== undefined && sameHit(previous, hit) ? previous : hit;
            if (reported !== undefined) {
                held.set(card, reported);
            }
            found.set(key, reported);
            return reported;
        };
    });

    // A review or a test found by the name it repeats, while the conversation it repeats it from is a result already: one
    // answer drawn twice or thrice, and counted so (2026-12-24, "Code review" rows with no word in them marked). With its
    // origin renamed or gone it is the one place the name still stands, so it stays.
    const repeats = (agent: FleetAgent): boolean => {
        const of = agent.fresh?.of;
        const origin = of === undefined ? undefined : (useAgents().agentById(of) ?? archived.value.find((filed) => filed.id === of));
        return origin !== undefined && finder.value(origin) !== undefined;
    };
    const hitOf = (agent: FleetAgent): AgentHit | undefined => {
        const hit = finder.value(agent);
        return hit?.echo === true && repeats(agent) ? undefined : hit;
    };

    const matches = (agent: FleetAgent): boolean => !active.value || hitOf(agent) !== undefined;
    const snippetOf = (agent: FleetAgent): MatchSnippet | undefined => hitOf(agent)?.snippet;
    // The same object while the answer stands (`held`), so it can ride in a card's `v-memo` as `snippetOf` does.
    const idMatchOfAgent = (agent: FleetAgent): IdMatch | undefined => hitOf(agent)?.id;
    // The query is this agent's id, branch or session id, whole: the card the board leads with and Enter opens.
    const exact = (agent: FleetAgent): boolean => hitOf(agent)?.id?.exact === true;
    // The query is in its title: a conversation about the words, which its lane leads with over the ones that mention them.
    const titled = (agent: FleetAgent): boolean => {
        const hit = hitOf(agent);
        return hit !== undefined && hit.id === undefined && hit.snippet === undefined;
    };

    // The query is in the name a stack's card goes by (extensionRuns.stackTitleOf), which is on no run's title: asked of the
    // card alone, or every earlier run in its tray would answer for the name above them.
    const wears = (card: FleetAgent): boolean => {
        const worn = active.value ? stackTitleOf(card, jobLabel) : undefined;
        return worn !== undefined && indexOfTerm(matchCase.value ? worn : worn.toLowerCase(), needle.value) !== -1;
    };

    // The `Aa` switch itself, one preference so every surface shows the same one.
    const archivedMatches = computed(() => {
        if (!active.value) {
            return [];
        }
        const onBoard = new Set(useAgents().fleet.value.map((agent) => agent.id));
        return archived.value.filter((agent) => !onBoard.has(agent.id) && hitOf(agent) !== undefined);
    });

    // Matches agents off the board, in the archive, since a filter answering "no matches" for something one click away
    // is unforgivable. Excludes anything already lifted back onto the live lanes, to avoid reporting one chat as two
    // results.
    const sessionMatches = computed<readonly ChatSession[]>(() => {
        if (!active.value) {
            return [];
        }
        const { fleet } = useAgents();
        const carded = new Set([...fleet.value, ...archived.value].flatMap((agent) => (agent.sessionId === undefined ? [] : [agent.sessionId])));
        return sessions.value.filter((session) => !carded.has(session.id));
    });

    return {
        query,
        needle,
        // Conversations no agent owns; sessions a fleet agent already carries are dropped so one chat isn't reported
        // twice.
        matchCase,
        active,
        matches,
        snippetOf,
        idMatchOf: idMatchOfAgent,
        exact,
        titled,
        wears,
        archivedMatches,
        sessionMatches,
        // The visible list may not be all of it, said instead of treating a partial answer as the whole fleet.
        partial,
    };
}
