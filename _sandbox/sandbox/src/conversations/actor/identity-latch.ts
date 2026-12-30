import { parentOfActor } from "../../auth/principal.js";
import { opt } from "../../opt.js";
import type { BeginTurn } from "./conversation-decide.js";
import type { Identity, PersistedAgent } from "../registry/agents-store.js";

// WHAT A CONVERSATION'S IDENTITY LATCHES as its turns begin (registry/agents-registry.ts `begin`): the fence it was born with,
// everyone whose word it acts on, and the rest of what its opening turn decides once. Out of the registry, which only
// writes these, so the rules can be read in one place.

// The fence it was born with: kept once set, else the opening turn's, else the parent's for a spawned child. A child
// inherits rather than starting unfenced, since a delegate a fenced turn opens is that turn continuing by other means.
// `undefined` is the whole workspace, so a child of an unfenced parent is unfenced too, which is the same answer.
const areasOfConversation = (
    existing: Identity,
    turn: BeginTurn,
    entryOf: (id: string) => PersistedAgent | undefined,
): { readonly areas?: string[] } => {
    if (existing.areas !== undefined) {
        return { areas: [...existing.areas] };
    }
    const parentId = parentOfActor(existing.startedBy ?? turn.startedBy);
    const inherited = turn.areas ?? (parentId === undefined ? undefined : entryOf(parentId)?.identity.areas);
    return inherited === undefined ? {} : { areas: [...inherited] };
};

// Everyone whose word this conversation acts on: kept once set, and grown by each person who asks it for a turn. A turn
// an agent speaks (a spawned child's opening, a peer's message) brings that conversation's people with it, since its
// words are theirs at one remove. Never shrinks: what the conversation may spend is what every one of them may
// (secrets/credential-reach.ts), so a person joining narrows it and nobody leaving widens it. A row from before the field
// starts from the member it belongs to, the one person it can name.
export const peopleOfConversation = (
    held: PersistedAgent,
    turn: BeginTurn,
    entryOf: (id: string) => PersistedAgent | undefined,
): { readonly people?: string[] } => {
    const speaking = parentOfActor(turn.startedBy);
    const joined = [
        ...(held.identity.people ?? (held.social.owner === undefined ? [] : [held.social.owner.email])),
        ...(turn.owner === undefined ? [] : [turn.owner.email]),
        ...(speaking === undefined ? [] : (entryOf(speaking)?.identity.people ?? [])),
    ];
    const people = [...new Set(joined.map((email) => email.toLowerCase()))];
    return people.length === 0 ? {} : { people };
};

// Every service this conversation's turns ran as (seams/turn-starter.ts `runAs`), grown like `people` and for the same
// reason: what it may reach is what every one of them may, so a service joining narrows it and none leaving widens it.
// A turn an agent speaks brings that conversation's services with it, as it brings its people.
export const servicesOfConversation = (
    held: PersistedAgent,
    turn: BeginTurn,
    entryOf: (id: string) => PersistedAgent | undefined,
): { readonly services?: string[] } => {
    const speaking = parentOfActor(turn.startedBy);
    const services = [
        ...new Set([
            ...(held.identity.services ?? []),
            ...(turn.runAs === undefined ? [] : [turn.runAs]),
            ...(speaking === undefined ? [] : (entryOf(speaking)?.identity.services ?? [])),
        ]),
    ];
    return services.length === 0 ? {} : { services };
};

// A fresh session's link, kept once set, with one exception: a scheduled send that opens one (a review booked on a session
// still at work, AgentTurn.sendAfterTurn) latches it at the booking, before any turn of it ran, and the work it is cut
// from is the origin's as its first turn finds it. That turn's instant is its `at` then, not the booking's: left at the
// booking, the review read as stale the moment it finished, its origin having worked on after the booking was made.
const freshOf = (existing: Identity, turn: BeginTurn, opening: boolean): Identity["fresh"] => {
    const kept = existing.fresh;
    if (kept === undefined || !opening || turn.fresh?.of !== kept.of) {
        return kept ?? turn.fresh;
    }
    return { ...kept, at: turn.fresh.at };
};

// Who started it. Only the turn it is born with makes it an agent's child: what a child comes to goes into its parent's
// checkout, and a conversation the sandbox started has no starter, so on 2026-12-30 the first agent to write to main's CI
// fixer became its parent, and its fixes for main waited in that agent's checkout. A person who writes to one is named.
const starterOf = (existing: Identity, turn: BeginTurn, born: boolean): string | undefined =>
    existing.startedBy ?? (born || parentOfActor(turn.startedBy) === undefined ? turn.startedBy : undefined);

// How far a conversation has come as a turn of it begins: `born` with this one, or no turn of it `run` yet (an entry a
// booking opened).
interface Opening {
    readonly born: boolean;
    readonly unrun: boolean;
}

// Latched with the conversation: each field keeps the first answer it got, and a later turn's differing role does
// not move the conversation to another project.
export const identityOf = (
    existing: Identity,
    turn: BeginTurn,
    entryOf: (id: string) => PersistedAgent | undefined,
    { born, unrun }: Opening = { born: false, unrun: false },
): Identity => ({
    ...opt("origin", existing.origin ?? turn.origin),
    ...opt("extension", existing.extension ?? turn.extension),
    ...opt("startedBy", starterOf(existing, turn, born)),
    ...areasOfConversation(existing, turn, entryOf),
    ...opt("checkoutPaths", existing.checkoutPaths === undefined ? turn.checkoutPaths === undefined ? undefined : [...turn.checkoutPaths] : [...existing.checkoutPaths]),
    ...opt("startIn", existing.startIn ?? turn.startIn),
    ...opt("actsAs", existing.actsAs ?? turn.profile.actsAs),
    ...opt("forkedFrom", existing.forkedFrom ?? turn.forkedFrom),
    ...opt("fresh", freshOf(existing, turn, unrun)),
    ...opt("home", existing.home ?? turn.home),
});
