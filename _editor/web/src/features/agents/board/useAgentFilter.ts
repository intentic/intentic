import { FILED_QUOTES, matchOf, type MatchSnippet, quoteOf, type Speaker, searchable, searchTermOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { useQuery } from "@tanstack/vue-query";
import { useSettled } from "@intentic/ui/async";
import { useRemembered } from "@intentic/ui";
import { computed, type Ref, shallowRef } from "vue";
import { boolPreference } from "@intentic/ui/preference";
import { heldDrafts } from "../../../models/conversations/drafts/composerDrafts";
import { draftPreview } from "../../../models/conversations/drafts/draftPreview";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { useChat } from "../../../models/conversations/run/useChat";
import { askedWords } from "../../../models/conversations/transcript/transcript";
import type { ChatSession } from "../../../models/conversations/run/useChat-sessions";
import { sandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { holdsTerm } from "../../../models/fleet/board/holdsTerm";
import { useAgents } from "../../../models/fleet/useAgents";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { handleOf, type IdMatch, idMatchOf } from "./idMatch";
import { kindTitle } from "../../../models/fleet/board/childLook";
import { stackTitleOf } from "../../../models/agent-status/extensionRuns";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { modelLabelFor } from "../../../models/providers/providerCatalog";
import { keepWithinSandbox, rpcKey } from "../../../lib/queryKeys";

// Filters the fleet by what was said or drafted, as a factory (not a singleton) so each surface owns its own query. Matches
// in two tiers, local per keystroke over open transcripts, titles and unsent drafts, debounced daemon for the rest, merged
// as a union so refining a query never empties the board: until the daemon answers, what is left of its last answer is what
// still holds the words as they now read. Match case is shared across every surface since it's a reading habit, not a
// per-search setting; minimum two characters besides spaces, matching the daemon's own floor. Spaces are never trimmed:
// " ui " asks for the word, and the tiers read it by one rule (agent-search.ts).

// A match snippet as the board shows it: the wire shape, or a match from a conversation's unsent draft.
export type BoardSnippet = MatchSnippet & { readonly draft?: true };

// What an open conversation said, matchable without asking the daemon: both user and assistant text, whitespace collapsed
// once here rather than per test, since the board asks about a card roughly seven times per render.
interface SpokenLine {
    readonly text: string;
    readonly speaker: Speaker;
}

interface LocalDraft {
    readonly text: string;
    readonly box?: string | undefined;
}

const collapse = (text: string): string => text.replace(/\s+/gu, ` `).trim();

const linesOf = (conversation: Conversation): readonly SpokenLine[] =>
    conversation.transcript.messages.value.flatMap((message) => {
        const asked = askedWords(message);
        if (asked === undefined && message.role !== `assistant`) {
            return [];
        }
        const text = collapse(asked ?? message.text);
        return [
            {
                text,
                speaker: asked === undefined ? (`agent` as const) : (`user` as const),
            },
        ];
    });

// The user's own words win when both sides match, as the daemon's index does it: a query is typed from memory of one's
// own phrasing. Counted with the rest, so a card tells a conversation about the words from one that names them once. Lines
// with the words apart answer only where none has them together.
const snippetFor = (lines: readonly SpokenLine[], needle: string, caseSensitive: boolean): MatchSnippet | undefined => {
    const { together, apart = [] } = Object.groupBy(lines, (spoken) => matchOf(spoken.text, needle, caseSensitive) ?? `none`);
    const hits = together ?? apart;
    const quoted = hits.find((spoken) => spoken.speaker === `user`) ?? hits[0];
    return quoted === undefined
        ? undefined
        : {
              text: quoteOf(quoted.text, needle, caseSensitive),
              speaker: quoted.speaker,
              messages: hits.length,
              ...(together === undefined ? { apart: true as const } : {}),
          };
};

// An unsent draft's match, marked so the card labels it as a draft rather than something already sent.
const draftSnippetFor = (text: string, needle: string, caseSensitive: boolean): BoardSnippet | undefined => {
    const how = matchOf(text, needle, caseSensitive);
    if (how === undefined) {
        return undefined;
    }
    return how === `apart`
        ? { text: quoteOf(text, needle, caseSensitive), speaker: `user`, draft: true, apart: true }
        : { text: quoteOf(text, needle, caseSensitive), speaker: `user`, draft: true };
};

// What this browser saw said and what the daemon found said, as one: the words together beat them apart, then this
// browser's line. An open chat may hold only its last page, so the count is the fuller of the two.
const saidBy = (local: MatchSnippet | undefined, answered: MatchSnippet | undefined): MatchSnippet | undefined => {
    if (local === undefined || answered === undefined) {
        return local ?? answered;
    }
    if (local.apart !== answered.apart) {
        return local.apart === true ? answered : local;
    }
    return { ...local, messages: Math.max(local.messages ?? 0, answered.messages ?? 0) };
};

// A match and its evidence; neither is present when the hit was the title, which the card already shows. `id` is set
// when the query named the agent's id (idMatch.ts), which outranks anything it also said: a pasted id is looking for
// that card, not for the conversations that mention it; or the model it runs on, the last thing asked and the one fact a
// found card would not otherwise say (AgentCard's `found`).
interface AgentHit {
    readonly snippet?: BoardSnippet;
    readonly id?: IdMatch;
    // Found only by its origin's name, which a review's or a test's title repeats (`repeats`).
    readonly echo?: true;
}

// Whether two answers for one card say the same thing, so the first object can keep standing for both.
const sameSnippet = (left: BoardSnippet | undefined, right: BoardSnippet | undefined): boolean =>
    left === right ||
    (left !== undefined &&
        right !== undefined &&
        left.text === right.text &&
        left.speaker === right.speaker &&
        left.draft === right.draft &&
        left.messages === right.messages &&
        left.apart === right.apart);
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
    const name = modelNamesOf(agent).find((candidate) => holdsTerm(candidate, term, caseSensitive));
    return name === undefined ? undefined : { text: name, mark: term, exact: false, words: true };
};

// What one evaluation of the filter knows, read once per reactive change rather than per card.
interface HitInputs {
    readonly term: string;
    readonly caseSensitive: boolean;
    // The query read as a handle as well, undefined while it reads only as words.
    readonly named: ReturnType<typeof handleOf>;
    readonly lines: readonly SpokenLine[];
    readonly draft: string | undefined;
    readonly answered: AgentHit | undefined;
}

// One card's match, strongest evidence first: its id, its title (or the opening preview an untitled card shows), what
// this browser saw said, what the daemon found said, its unsent draft, then its model. A title hit carries no evidence,
// since the card already shows it.
const hitFor = (agent: FleetAgent, inputs: HitInputs): AgentHit | undefined => {
    const { term, caseSensitive, named, answered } = inputs;
    const id = named === undefined ? undefined : idMatchOf(agent, named);
    if (id !== undefined) {
        return { id };
    }
    const names = (title: string | undefined): boolean => title !== undefined && holdsTerm(title, term, caseSensitive);
    // "Code review: Draft the release notes" is about the release notes only as far as its origin is, so what it said
    // itself is the better evidence, and its title counts last.
    const kind = kindTitle(agent);
    const echo = names(agent.title) && kind !== undefined && !names(kind);
    if (names(agent.title) && !echo) {
        return {};
    }
    // An untitled draft card on the board shows its opening words as its title (AgentCard); BeyondResults does not.
    const preview = agent.title === undefined && agent.archivedAt === undefined ? draftPreview(inputs.draft ?? ``) : undefined;
    if (names(preview)) {
        return {};
    }
    const snippet = saidBy(snippetFor(inputs.lines, term, caseSensitive), answered?.snippet);
    const draft = inputs.draft === undefined ? undefined : draftSnippetFor(inputs.draft, term, caseSensitive);
    const evidence: BoardSnippet | undefined =
        draft === undefined ? snippet : snippet === undefined ? draft : snippet.apart === true && draft.apart !== true ? draft : snippet;
    if (evidence !== undefined) {
        return { snippet: evidence };
    }
    if (echo) {
        return { echo };
    }
    if (answered !== undefined) {
        return answered;
    }
    const model = modelMatchOf(agent, term, caseSensitive);
    return model === undefined ? undefined : { id: model };
};

const DEBOUNCE_MS = 150;

// How far ahead of the filed matches on screen their quotes are asked for: two presses of "show more".
const QUOTES_AHEAD = 80;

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
        if (!searchable(needle.value)) {
            return false;
        }
        if (settled.value !== needle.value || (fleetSearch.isFetching.value && (fleetOlder.value || fleetSearch.data.value === undefined)) || sessionSearch.isFetching.value) {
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

// `jobLabel`: what an extension's job is called (extensionRuns.useJobLabel), which names the stack its runs are drawn as.
export function useAgentFilter(jobLabel: (job: string) => string | undefined) {
    const { archived, archiveLoading } = useAgents();

    const query = useRemembered(`agents.query`, ``, `filter`);
    // Folded once to whatever case rule is in force, so every tier runs a substring test against a haystack folded the
    // same way. Whitespace runs fold to one space, as every searched line is folded; spaces at the ends stay.
    const needle = computed(() => (matchCase.value ? searchTermOf(query.value) : searchTermOf(query.value).toLowerCase()));
    const active = computed(() => searchable(needle.value));

    const { remote, sessions, partial: asking, quoteAhead } = useDaemonTier(needle);
    // An archived hit has a card to be shown by only once the archive has been read.
    const partial = computed(() => asking.value || (active.value && archiveLoading.value));

    // What this browser can match, indexed once per change rather than re-read per card. Gated on `active` so an empty
    // box costs nothing and a streaming turn doesn't rebuild the index every frame.
    const localLines = computed<ReadonlyMap<string, readonly SpokenLine[]>>(() => {
        if (!active.value) {
            return new Map();
        }
        return new Map(useChat().conversations.value.map((conversation) => [conversation.conversationId, linesOf(conversation)]));
    });
    // Every unsent draft with words in it, collapsed once per change while filtering: covers both open composers and closed
    // draft cards (synced from the daemon or kept in this browser). Gated on `active` so typing while unfiltered costs nothing.
    const localDrafts = computed<ReadonlyMap<string, LocalDraft>>(() => {
        if (!active.value) {
            return new Map();
        }
        return new Map(
            heldDrafts.value.flatMap((draft) => {
                const text = collapse(draft.text);
                return text === `` ? [] : [[draft.conversationId, { text, box: draft.box }] as const];
            }),
        );
    });

    // A hit's identity held across evaluations, since `snippetOf` feeds `v-memo`: a same-content object avoids
    // redrawing every matched card on every roster frame. Keyed by card, not by card-and-title.
    const held = new Map<string, AgentHit>();

    // A memoising closure re-minted on every reactive change (query, case rule, transcripts, drafts, daemon reply), since the
    // board tests every card in a lane several times per render. The title and the session id ride in the memo key, being
    // the inputs read lazily off the agent handed in that can change under the same card, and so does the model.
    const finder = computed(() => {
        const on = active.value;
        const term = needle.value;
        const caseSensitive = matchCase.value;
        const index = localLines.value;
        const drafts = localDrafts.value;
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
            const heldDraft = drafts.get(agent.id);
            const draft = heldDraft?.box === agent.sandboxId ? heldDraft?.text : undefined;
            const hit = hitFor(agent, { term, caseSensitive, named, lines: index.get(agent.id) ?? [], draft, answered: answered.get(agent.id) });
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

    // Matches agents off the board, in the archive, since a filter answering "no matches" for something one click away
    // is unforgivable. Excludes anything already lifted back onto the live lanes, to avoid reporting one chat as two
    // results.
    const archivedMatches = computed(() => {
        if (!active.value) {
            return [];
        }
        const onBoard = new Set(useAgents().fleet.value.map((agent) => agent.id));
        return archived.value.filter((agent) => !onBoard.has(agent.id) && hitOf(agent) !== undefined);
    });

    // Conversations no agent owns; sessions a fleet agent already carries are dropped so one chat isn't reported twice.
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
