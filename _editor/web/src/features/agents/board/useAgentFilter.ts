import { FILED_QUOTES, matchOf, searchable, searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { useQuery } from "@tanstack/vue-query";
import { useSettled } from "@intentic/ui/async";
import { useRemembered } from "@intentic/ui";
import { computed, type Ref, shallowRef } from "vue";
import { boolPreference } from "@intentic/ui/preference";
import type { ChatSession } from "../../../models/conversations/run/useChat-sessions";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { holdsTerm } from "../../../models/fleet/board/holdsTerm";
import { useAgents } from "../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { type AgentHit, type Asked, hitFor, modelMatcher, sameHit } from "./agentHit";
import { handleOf, type IdMatch } from "./idMatch";
import { useQueryPace } from "./queryPace";
import { type BoardSnippet, useSaidHere } from "./saidHere";
import { stackTitleOf } from "../../../models/agent-status/extensionRuns";
import { keepWithinSandbox, rpcKey } from "../../../lib/queryKeys";

// Filters the fleet by what was said or drafted, as a factory (not a singleton) so each surface owns its own query. The
// field's words are the board's a moment after they are typed (queryPace.ts), never in the key's own task. Matches in two
// tiers, local over open transcripts, titles and unsent drafts (saidHere.ts), debounced daemon for the rest, merged as a
// union so refining a query never empties the board: until the daemon answers, what is left of its last answer is what
// still holds the words as they now read. Match case is shared across every surface since it's a reading habit, not a
// per-search setting; minimum two characters besides spaces, matching the daemon's own floor. Spaces are never trimmed:
// " ui " asks for the word, and the tiers read it by one rule (agent-search.ts).

export type { BoardSnippet } from "./saidHere";

// One card, addressed by box and id, never id alone: ids are minted per daemon and a wider board can hold two cards
// sharing one.
const cardKey = (agent: FleetAgent): string => `${agent.sandboxId ?? ``}/${agent.id}`;

const DEBOUNCE_MS = 150;

// How far ahead of the filed matches on screen their quotes are asked for: two presses of "show more".
const QUOTES_AHEAD = 80;

// The case rule, shared by every filter field and remembered across reloads and windows: the ref is the preference, so
// no caller has to save it.
const matchCase = boolPreference(`ui-fleet-filter-case`);

// The daemon's half of the filter: what it answered for the words as they settle, and whether that answer is whole.
// `typed` is the field's own words and `needle` the ones the board has read: the daemon is asked off the first, so its
// answer never waits on the board as well, and what stands on the board is held to the second.
const useDaemonTier = (typed: Readonly<Ref<string>>, needle: Readonly<Ref<string>>) => {
    const { reachable } = useSandbox();
    // The daemon tier's input, trailing the typed one so a keystroke burst becomes one request. Read off the folded words,
    // not the field's own, so a doubled space doesn't spend a round trip.
    const settled = useSettled(typed, DEBOUNCE_MS);

    const enabled = computed(() => reachable.value && searchable(settled.value));

    // Flipping `Aa` re-asks at once rather than debouncing with the text, and rides in the key as well as the request,
    // since the same words under the other rule cache separately.
    const search = computed(() => (matchCase.value ? { query: settled.value, caseSensitive: `true` as const } : { query: settled.value }));

    // The daemon quotes the filed matches a reader is likely to see and names the rest; a list paged further asks for more.
    // Other words start over.
    const paged = shallowRef<{ readonly words: object; readonly quotes: number }>();
    const quotes = computed(() => (paged.value?.words === search.value ? paged.value.quotes : FILED_QUOTES));
    const quoteAhead = (shown: number): void => {
        if (shown + QUOTES_AHEAD > quotes.value) {
            paged.value = { words: search.value, quotes: shown + QUOTES_AHEAD + FILED_QUOTES };
        }
    };
    const fleetAsk = computed(() => (quotes.value === FILED_QUOTES ? search.value : { ...search.value, quotes: quotes.value }));
    const fleetKey = computed(() => rpcKey(`agents.search`, fleetAsk.value));
    const fleetSearch = useQuery({
        queryKey: fleetKey,
        queryFn: async ({ signal }) => {
            const words = search.value;
            return { ...(await sandboxRpc.agents.search(fleetAsk.value, { signal })), words };
        },
        enabled,
        placeholderData: keepWithinSandbox(fleetKey),
    });
    // An answer to these very words stands whole while more of it is quoted.
    const fleetOlder = computed(() => {
        const words = fleetSearch.data.value?.words;
        return fleetSearch.isPlaceholderData.value && (words?.query !== search.value.query || words.caseSensitive !== search.value.caseSensitive);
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

    // THE ANSWER ON HAND MAY BE TO THE WORDS BEFORE THESE: of an older one, only what holds the words as typed now stands
    // until the new one is in. Shown whole, "ic" stayed on the board as the answer to " ic " for as long as that took, and
    // the spaces read as ignored (2026-12-25).
    const current = (older: boolean): boolean => settled.value === needle.value && !older;
    const holds = (text: string | undefined): boolean => text !== undefined && matchOf(text, needle.value, matchCase.value) !== undefined;
    const answers = <T>(rows: readonly T[] | undefined, older: boolean, says: (row: T) => boolean): readonly T[] => {
        if (rows === undefined || !searchable(needle.value)) {
            return [];
        }
        return current(older) ? rows : rows.filter(says);
    };

    // The daemon's answer by agent id; one found by its title alone is this browser's to find again.
    const remote = computed<ReadonlyMap<string, AgentHit>>(
        () =>
            new Map(
                answers(fleetSearch.data.value?.matches, fleetOlder.value, ({ snippet }) => holds(snippet?.text)).map((match) => [
                    match.id,
                    match.snippet === undefined ? {} : { snippet: match.snippet },
                ]),
            ),
    );

    // Whether the local+daemon merge is complete, distinct from whether a request is in flight: partial while the
    // daemon hasn't answered for the current query, or has answered but says its own index is still filling.
    const partial = computed(() => {
        if (!searchable(typed.value)) {
            return false;
        }
        if (needle.value !== typed.value || settled.value !== typed.value || (fleetSearch.isFetching.value && (fleetOlder.value || fleetSearch.data.value === undefined)) || sessionSearch.isFetching.value) {
            return true;
        }
        return fleetSearch.data.value?.indexing === true;
    });

    const sessions = computed<readonly ChatSession[]>(() =>
        answers(
            sessionSearch.data.value?.sessions,
            sessionSearch.isPlaceholderData.value,
            ({ title, snippet }) => holds(title) || holds(snippet?.text),
        ),
    );
    return { remote, sessions, partial, quoteAhead };
};

/** The conversations no agent carries: a session one of `agents` runs in is that agent's card, and one chat is one result. */
export const uncarded = (sessions: readonly ChatSession[], agents: readonly Pick<FleetAgent, `sessionId`>[]): readonly ChatSession[] => {
    const carded = new Set(agents.map((agent) => agent.sessionId));
    return sessions.filter((session) => !carded.has(session.id));
};

// `jobLabel`: what an extension's job is called (extensionRuns.useJobLabel), which names the stack its runs are drawn as.
export function useAgentFilter(jobLabel: (job: string) => string | undefined) {
    const { fleet, archived, archiveLoading, agentById } = useAgents();

    // What the field holds, which nothing but the field draws: the board reads `asked`, the same words at its own pace.
    const query = useRemembered(`agents.query`, ``, `filter`);
    const { asked, catchUp } = useQueryPace(query);
    // Folded once to whatever case rule is in force, so every tier runs a substring test against a haystack folded the
    // same way. Whitespace runs fold to one space, as every searched line is folded; spaces at the ends stay. Empty until
    // there is enough to search for: the first letter of a word marked itself on every title of the board and drew all of
    // it again, for a filter that was not on yet.
    const folded = (text: string): string => {
        const term = searchTermOf(text);
        return !searchable(term) ? `` : matchCase.value ? term : term.toLowerCase();
    };
    const needle = computed(() => folded(asked.value));
    const active = computed(() => needle.value !== ``);

    const { remote, sessions, partial: asking, quoteAhead } = useDaemonTier(computed(() => folded(query.value)), needle);
    // An archived hit has a card to be shown by only once the archive has been read.
    const partial = computed(() => asking.value || (active.value && archiveLoading.value));

    const { said, drafts } = useSaidHere(needle, matchCase, active);

    // A hit's identity held across evaluations, since `snippetOf` feeds `v-memo`: a same-content object avoids
    // redrawing every matched card on every roster frame. Keyed by card, not by card-and-title. Only a hit with evidence
    // of its own: the others are one object for every card (agentHit.ts).
    const held = new Map<string, AgentHit>();
    const steady = (agent: FleetAgent, hit: AgentHit): AgentHit => {
        if (hit.snippet === undefined && hit.id === undefined) {
            return hit;
        }
        const card = cardKey(agent);
        const previous = held.get(card);
        if (previous !== undefined && sameHit(previous, hit)) {
            return previous;
        }
        held.set(card, hit);
        return hit;
    };

    // A memoising closure re-minted on every reactive change (query, case rule, transcripts, drafts, daemon reply), since the
    // board tests every card in a lane several times per render. By the card's own object: the fleet and the archive hand
    // over a new one whenever anything of a card changed (useAgents-fleet stabilizeFleetEntry), a title or a session with it.
    const finder = computed(() => {
        if (!active.value) {
            return undefined;
        }
        const words: Asked = {
            term: needle.value,
            caseSensitive: matchCase.value,
            named: handleOf(asked.value),
            model: modelMatcher(needle.value, matchCase.value),
        };
        const heard = said.value;
        const unsent = drafts.value;
        const answered = remote.value;
        const found = new Map<FleetAgent, AgentHit | undefined>();
        return (agent: FleetAgent): AgentHit | undefined => {
            const known = found.get(agent);
            if (known !== undefined || found.has(agent)) {
                return known;
            }
            const draft = unsent.get(agent.id);
            const hit = hitFor(agent, words, {
                said: heard.get(agent.id),
                draft: draft?.box === agent.sandboxId ? draft?.text : undefined,
                answered: answered.get(agent.id),
            });
            const kept = hit === undefined ? undefined : steady(agent, hit);
            found.set(agent, kept);
            return kept;
        };
    });

    // A review or a test found by the name it repeats, while the conversation it repeats it from is a result already: one
    // answer drawn twice or thrice, and counted so (2026-12-24, "Code review" rows with no word in them marked). With its
    // origin renamed or gone it is the one place the name still stands, so it stays.
    const repeats = (agent: FleetAgent): boolean => {
        const of = agent.fresh?.of;
        const origin = of === undefined ? undefined : agentById(of);
        return origin !== undefined && finder.value?.(origin) !== undefined;
    };
    const hitOf = (agent: FleetAgent): AgentHit | undefined => {
        const hit = finder.value?.(agent);
        return hit?.echo === true && repeats(agent) ? undefined : hit;
    };

    const matches = (agent: FleetAgent): boolean => !active.value || hitOf(agent) !== undefined;
    const snippetOf = (agent: FleetAgent): BoardSnippet | undefined => hitOf(agent)?.snippet;
    // The same object while the answer stands (`held`), so it can ride in a card's `v-memo` as `snippetOf` does.
    const idOf = (agent: FleetAgent): IdMatch | undefined => hitOf(agent)?.id;
    // The query is this agent's id, branch or session id, whole: the card the board leads with and Enter opens.
    const exact = (agent: FleetAgent): boolean => hitOf(agent)?.id?.exact === true;
    // The query is in its title: a conversation about the words, which its lane leads with over the ones that mention them.
    const titled = (agent: FleetAgent): boolean => {
        const hit = hitOf(agent);
        return hit !== undefined && hit.id === undefined && hit.snippet === undefined;
    };

    // Said in it, its words together, and said in it but apart: the weakest match there is, listed after every other.
    const mentions = (agent: FleetAgent): boolean => {
        const hit = hitOf(agent);
        return hit?.snippet !== undefined && hit.snippet.apart !== true;
    };
    const apart = (agent: FleetAgent): boolean => hitOf(agent)?.snippet?.apart === true;

    // The query is in the name a stack's card goes by (extensionRuns.stackTitleOf), which is on no run's title: asked of the
    // card alone, or every earlier run in its tray would answer for the name above them.
    const wears = (card: FleetAgent): boolean => {
        const worn = active.value ? stackTitleOf(card, jobLabel) : undefined;
        return worn !== undefined && holdsTerm(worn, needle.value, matchCase.value);
    };

    // The archive less what has been lifted back onto the live lanes, or one chat would be two results: the same list for
    // as long as neither changed, so the roster's tick, about one a second per running turn, asks no filed card again.
    const filed = computed<readonly FleetAgent[]>((was) => {
        const onBoard = new Set(fleet.value.map((agent) => agent.id));
        const off = archived.value.filter((agent) => !onBoard.has(agent.id));
        return was?.length === off.length && off.every((agent, at) => agent === was[at]) ? was : off;
    });
    // Matches agents off the board, in the archive, since a filter answering "no matches" for something one click away
    // is unforgivable.
    const archivedMatches = computed(() => (active.value ? filed.value.filter((agent) => hitOf(agent) !== undefined) : []));

    // Conversations no agent owns; sessions a fleet agent already carries are dropped so one chat isn't reported twice.
    const sessionMatches = computed<readonly ChatSession[]>(() => {
        if (!active.value || sessions.value.length === 0) {
            return [];
        }
        return uncarded(sessions.value, [...fleet.value, ...archived.value]);
    });

    // Taken off by a press elsewhere, which goes on to what the filter was hiding: the board is whole on its next line.
    const clear = (): void => {
        query.value = ``;
        catchUp();
    };

    return {
        // The field's own words: read nowhere but in it (BoardSearch), or every letter would draw whatever read them.
        query,
        clear,
        // The words as the board has read them, empty while they are too few to search for.
        needle,
        // For a key that acts on the results: the board reads what the field holds now, not a moment later.
        catchUp,
        // The `Aa` switch itself, one preference so every surface shows the same one.
        matchCase,
        active,
        matches,
        snippetOf,
        idMatchOf: idOf,
        exact,
        titled,
        mentions,
        apart,
        wears,
        archivedMatches,
        sessionMatches,
        // Told how many filed matches are on screen, so the next ones have their quotes by the time they are.
        quoteAhead,
        // The visible list may not be all of it, said instead of treating a partial answer as the whole fleet.
        partial,
    };
}
