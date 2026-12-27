import { matchOf, type MatchSnippet, quoteOf } from "@intentic/sandbox-contract/schemas/agent-search";
import { providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { draftPreview } from "../../../models/conversations/drafts/draftPreview";
import { kindTitle } from "../../../models/fleet/board/childLook";
import { holdsTerm } from "../../../models/fleet/board/holdsTerm";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { modelLabelFor } from "../../../models/providers/providerCatalog";
import { type Handle, type IdMatch, idMatchOf } from "./idMatch";
import { type BoardSnippet, sameSnippet } from "./saidHere";

// Whether one card answers the board's query, and by what: asked of every conversation there is on every reading of the
// words, 7,900 of them on the owner's board, so nothing here is worked out before the answer turns on it.

// A match and its evidence; neither is present when the hit was the title, which the card already shows. `id` is set
// when the query named the agent's id (idMatch.ts), which outranks anything it also said: a pasted id is looking for
// that card, not for the conversations that mention it; or the model it runs on, the last thing asked and the one fact a
// found card would not otherwise say (AgentCard's `found`).
export interface AgentHit {
    readonly snippet?: BoardSnippet;
    readonly id?: IdMatch;
    // Found only by its origin's name, which a review's or a test's title repeats (useAgentFilter `repeats`).
    readonly echo?: true;
}

// The two hits that carry no evidence, one object each: most of what a word finds, it finds in titles.
const TITLED: AgentHit = {};
const ECHO: AgentHit = { echo: true };

const sameId = (left: IdMatch | undefined, right: IdMatch | undefined): boolean =>
    left === right ||
    (left !== undefined && right !== undefined && left.text === right.text && left.mark === right.mark && left.exact === right.exact);

/** Whether two answers for one card say the same thing, so the first object can keep standing for both. */
export const sameHit = (left: AgentHit, right: AgentHit): boolean =>
    left.echo === right.echo && sameSnippet(left.snippet, right.snippet) && sameId(left.id, right.id);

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

// What a card says runs it, as the card names it (AgentCard's `model`), and the raw id as well, so either "opus" or the
// pasted id finds it. Falls back to the provider's name as the card does when no model is recorded.
const modelNamesOf = ({ provider, model }: Pick<FleetAgent, `provider` | `model`>): readonly string[] =>
    model === undefined ? [providerLabel(provider)] : [modelLabelFor(provider, model), model];

type ModelMatch = (agent: Pick<FleetAgent, `provider` | `model`>) => AgentHit | undefined;

/** The hit a card is by the model it runs on, looked up once per model: a year of conversations ran on a dozen of them. */
export const modelMatcher = (term: string, caseSensitive: boolean): ModelMatch => {
    const known = new Map<string, AgentHit | undefined>();
    return (agent) => {
        const key = `${agent.provider}/${agent.model ?? ``}`;
        if (!known.has(key)) {
            const name = modelNamesOf(agent).find((candidate) => holdsTerm(candidate, term, caseSensitive));
            known.set(key, name === undefined ? undefined : { id: { text: name, mark: term, exact: false, words: true } });
        }
        return known.get(key);
    };
};

/** What one reading of the query knows, the same for every card. */
export interface Asked {
    readonly term: string;
    readonly caseSensitive: boolean;
    // The query read as a handle as well, undefined while it reads only as words.
    readonly named: Handle | undefined;
    readonly model: ModelMatch;
}

/** What is known of one card besides itself: its match among what this browser saw said, its draft, the daemon's answer. */
export interface Known {
    readonly said: MatchSnippet | undefined;
    readonly draft: string | undefined;
    readonly answered: AgentHit | undefined;
}

// How a card's own name answers: it is about the words; it repeats them after its origin's name; or neither. "Code review:
// Draft the release notes" is about the release notes only as far as its origin is, so what it said itself is the better
// evidence, and its title counts last. An untitled draft card on the board shows its opening words as its title
// (AgentCard); BeyondResults does not.
const namedBy = (agent: FleetAgent, { term, caseSensitive }: Asked, draft: string | undefined): AgentHit | undefined => {
    if (agent.title === undefined) {
        const preview = draft === undefined || agent.archivedAt !== undefined ? undefined : draftPreview(draft);
        return preview !== undefined && holdsTerm(preview, term, caseSensitive) ? TITLED : undefined;
    }
    if (!holdsTerm(agent.title, term, caseSensitive)) {
        return undefined;
    }
    const kind = kindTitle(agent);
    return kind === undefined || holdsTerm(kind, term, caseSensitive) ? TITLED : ECHO;
};

/**
 * One card's match, strongest evidence first: its id, its title (or the opening preview an untitled card shows), what
 * this browser saw said, what the daemon found said, its unsent draft, then its model. A title hit carries no evidence,
 * since the card already shows it.
 */
export const hitFor = (agent: FleetAgent, asked: Asked, { said, draft, answered }: Known): AgentHit | undefined => {
    const id = asked.named === undefined ? undefined : idMatchOf(agent, asked.named);
    if (id !== undefined) {
        return { id };
    }
    const named = namedBy(agent, asked, draft);
    if (named === TITLED) {
        return TITLED;
    }
    const snippet = saidBy(said, answered?.snippet);
    const unsent = draft === undefined ? undefined : draftSnippetFor(draft, asked.term, asked.caseSensitive);
    const evidence = unsent !== undefined && (snippet === undefined || (snippet.apart === true && unsent.apart !== true)) ? unsent : snippet;
    return evidence === undefined ? (named ?? answered ?? asked.model(agent)) : { snippet: evidence };
};
