import { PASS_SCOPES, type PassScope } from "@intentic/sandbox-contract/protocol/doors/pass-scopes";
import type { Need, NeedAsk, NeedSubject, RouteNeed } from "@intentic/sandbox-contract/schemas/needs";
import { contactFor, tooOldForContacts } from "../../account-routing/person-contact.js";
import { type RouteAnswer, routeClientOf, type RouteTarget } from "../../account-routing/route-client.js";
import { routeNeedTitle, routeSubject } from "../../account-routing/route-subject.js";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { peopleFor } from "../../account-routing/who-asks.js";
import type { Services } from "../../composition.js";
import type { AskContext, Answerer, Met, NeedKindHandler, Resolved } from "../need-kinds.js";

// A person's leave for this sandbox to act as them in another (docs/architecture/account-routing.md, 2026-11-24): their own
// contact there, which only they can give, and only from an editor signed in to both sandboxes: the card's press pairs the
// two as that person's contacts (`POST /s2s/pairings` on both), then answers the need. Raised by a send that found no such
// contact (account-routing/person-contact.ts), or by an agent asking ahead (`needs ask route`); met once the contact is
// here, however it got there. A sandbox from before contacts is asked nothing: there is no contact to make with it.

export interface RouteNeedDeps {
    // The one person the raising conversation acts for, or why it cannot route as anyone.
    readonly personOf: (conversationId: string) => Promise<{ readonly person: string } | { readonly refused: string }>;
    // Where the platform says the target is, for that person.
    readonly locate: (target: string, person: string, scope: PassScope) => Promise<RouteAnswer>;
    // Whether that person's own accepted contact for the target is here.
    readonly held: (subject: Pick<RouteNeed, "target" | "address" | "person">) => Promise<boolean>;
    // Why the target cannot be a contact at all, its build being from before them; undefined when it can.
    readonly tooOld: (target: Pick<RouteTarget, "name" | "address">) => Promise<string | undefined>;
    // This sandbox's own tunnel id, which the other names it by.
    readonly self: () => string | undefined;
}

const ROUTED: readonly PassScope[] = PASS_SCOPES.filter((scope) => scope !== "report");

const sameEmail = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase();

const metFor = (subject: Pick<RouteNeed, "targetName" | "person" | "scopes">): Met => ({
    result: `${subject.person} allowed this sandbox to ${subject.scopes.join(", ")} in ${subject.targetName} as them.`,
    use: ["Send again: it goes over their contact there, and is admitted as them."],
});

export const routeNeed = (deps: RouteNeedDeps): NeedKindHandler => {
    const subjectOf = (need: Need): RouteNeed | undefined => (need.subject.kind === "route" ? need.subject : undefined);

    const resolve = async (ask: NeedAsk, context: AskContext): Promise<Resolved> => {
        if (ask.kind !== "route") {
            return { kind: "refused", code: "invalid", message: "Not a route ask." };
        }
        const scopes = (ask.scopes ?? ROUTED).filter((scope) => scope !== "report");
        if (scopes.length === 0) {
            return { kind: "met", message: "A report needs nobody's leave: `contacts report` sends it as it is." };
        }
        const who = await deps.personOf(context.conversationId);
        if ("refused" in who) {
            return { kind: "refused", code: "no_person", message: `Nothing was asked: ${who.refused}` };
        }
        const located = await deps.locate(ask.target, who.person, scopes[0] ?? "drop");
        if (!located.ok) {
            return { kind: "refused", code: "unrouted", message: `Nothing was asked: ${located.message}.` };
        }
        const subject = routeSubject(located.value, who.person, scopes, deps.self());
        if (await deps.held(subject)) {
            return { kind: "met", message: metFor(subject).result };
        }
        const tooOld = await deps.tooOld(located.value);
        if (tooOld !== undefined) {
            return { kind: "refused", code: "too_old", message: `Nothing was asked: ${tooOld}` };
        }
        return { kind: "raise", subject, title: routeNeedTitle(subject) };
    };

    return {
        resolve,
        check: async (need): Promise<Met | undefined> => {
            const subject = subjectOf(need);
            return subject !== undefined && (await deps.held(subject)) ? metFor(subject) : undefined;
        },
        // Their leave, so theirs alone to give or refuse; anyone else reads whom it waits on.
        mayAnswer: (need, by) => {
            const subject = subjectOf(need);
            if (subject === undefined || (by.email !== undefined && sameEmail(by.email, subject.person))) {
                return undefined;
            }
            return `Only ${subject.person} can answer this: it is their leave to act as them in ${subject.targetName}.`;
        },
        // The card's press has already made the contact on both sides; this only confirms it took.
        answer: async (need, answer, by: Answerer) => {
            const subject = subjectOf(need);
            if (subject === undefined || answer.kind !== "approve") {
                return { refused: "A route is answered by allowing it, or declined." };
            }
            if (by.email === undefined || !sameEmail(by.email, subject.person)) {
                return { refused: `Only ${subject.person} can allow this.` };
            }
            if (!(await deps.held(subject))) {
                return { refused: `This sandbox holds no contact of yours for ${subject.targetName} yet: press Allow again, signed in to both sandboxes.` };
            }
            return { status: "met", ...metFor(subject) };
        },
        nextTurn: () => false,
        key: (subject: NeedSubject) => (subject.kind === "route" ? `${subject.target}\u0000${subject.person.toLowerCase()}` : ""),
    };
};

/** The `route` need kind, wired to this daemon. */
export const routeNeedOf = (whole: () => Services) =>
    routeNeed({
        personOf: async (conversationId) => {
            const people = peopleFor(whole(), conversationId);
            if (people.length > 1) {
                return { refused: "this conversation acts for more than one person, so it routes as none of them" };
            }
            const person = people[0] ?? (await whole().ownerEmail());
            return person === undefined ? { refused: "this sandbox has no owner yet to route as" } : { person: person.toLowerCase() };
        },
        locate: (target, person, scope) => routeClientOf(whole()).routeTo({ scope, person, sandbox: target }),
        held: async ({ target, address, person }) => (await contactFor(whole().s2s, { kind: "person", person }, { sandboxId: target, address })) !== undefined,
        tooOld: (target) => tooOldForContacts(whole().s2s, target),
        self: () => sandboxIdFromToken(whole().config.connectToken),
    });
