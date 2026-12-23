import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { ModelPick } from "@intentic/sandbox-contract/schemas/chat-route";
import type { ModelOffer, ParsedPick } from "@intentic/sandbox-contract/models/model-offer";
import type { PresetSetup } from "@intentic/sandbox-contract/models/model-roles";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { type DecisionQuestion, sureChoice } from "../../engines/decision.js";
import { type RoleDecision, UnusableAnswerError } from "../../engines/role-answer.js";

// The router's reading (chat-router.ts) as typed questions, for a decision model: which role, off the same lines a model
// that writes text is shown, and how demanding the work is. Never which model: a list of names is not something it can
// weigh, and which account pays is arithmetic it gets wrong (1 right in 10, measured 2026-12-22 on d1 2B). The owner's
// own Low, Medium and High lists say which models each weight of work runs on.

export const NONE = "none";

// What is left for a model to answer once each half has answered what it can on its own. A half that settled itself —
// the only runnable model, a folder naming one role — is absent here, so it is never put to the judge, and a half
// the chat never asked about is absent for the same reason.
export interface Asked {
    readonly offer?: ModelOffer;
    readonly roles?: readonly Role[];
}

// What one reply was read as. Each half is undefined when it wasn't asked for; inside the role half, an undefined
// `id` is a deliberate `none` rather than a failure.
export interface RouteVerdict {
    readonly model?: ParsedPick;
    readonly role?: { readonly id: string | undefined; readonly token: string };
}

export type SiteOf = (capability: string) => string | undefined;

// What a role says of itself: its own brief, then what it carries, where it starts, and which sites it speaks through —
// words a message could echo. Account ids are excluded; only their sites are (`reddit`, not `reddit-work`).
export const roleFacts = (role: Role, siteOf: SiteOf): string => {
    const facts = [
        ...(role.brief === undefined ? [] : [role.brief.trim().replace(/\.$/u, "")]),
        ...(role.context === undefined
            ? []
            : [`Carries: ${role.context.repos.length === 0 ? "the workspace repository only" : role.context.repos.join(", ")}`]),
        ...(role.workspace?.startIn === undefined ? [] : [`Starts in: ${role.workspace.startIn}`]),
        ...(role.capabilities.length === 0 ? [] : [`Speaks through: ${[...new Set(role.capabilities.map((id) => siteOf(id) ?? id))].join(", ")}`]),
    ];
    return facts.length === 0 ? "" : `${facts.join(". ")}.`;
};

const roleQuestion = (roles: readonly Role[], siteOf: SiteOf): DecisionQuestion => ({
    instructions: "Which role should handle this new chat?",
    options: {
        ...Object.fromEntries(
            roles.map((role) => {
                const said = [...(role.label === undefined || role.label === role.id ? [] : [`${role.label}.`]), roleFacts(role, siteOf)].join(" ").trim();
                return [role.id, said === "" ? null : said];
            }),
        ),
        [NONE]: "The message is general or fits no role clearly better than the rest",
    },
});

const WEIGHT: DecisionQuestion = {
    instructions: "How demanding is this coding request for the AI model that will do it, over the whole conversation it starts?",
    options: {
        light: "A question, a rename, a one-file or mechanical edit; a small cheap model does it fine",
        medium: "Ordinary feature or fix work in a few known files",
        heavy: "Work across many files, a design decision, a bug whose cause is unknown, or a migration; needs the strongest model",
    },
};

export type PresetLists = Readonly<Record<PresetSetup, readonly ModelPin[]>>;

// Which lists a weight of work is looked for on, its own first. Where that one has nothing this chat may run, the
// stronger neighbour comes before the weaker: too much model finishes the work.
const LISTS: Readonly<Record<string, readonly PresetSetup[]>> = {
    light: ["low", "medium", "high"],
    medium: ["medium", "high", "low"],
    heavy: ["high", "medium", "low"],
};

/**
 * The model a weight of work opens on: the first of the owner's list for it that this chat may run, at that entry's
 * effort. No account is named, so whichever has the most room pays, as for any chat that names none.
 */
export const pickForWeight = (weight: string, lists: PresetLists, offer: ModelOffer): ModelPick | undefined => {
    for (const pin of (LISTS[weight] ?? []).flatMap((list) => lists[list])) {
        const offered = offer.models.find((model) => model.provider === pin.provider && model.model === pin.model);
        if (offered !== undefined) {
            const effort = pin.effort !== undefined && offered.efforts.includes(pin.effort) ? pin.effort : undefined;
            return { provider: pin.provider, model: pin.model, ...(effort === undefined ? {} : { effort }) };
        }
    }
    return undefined;
};

// The reading waits on nothing but this, so a decision model slower than it leaves the rest of the deadline to the next.
const PATIENCE_MS = 2_000;

/** The same halves as typed questions; `lists` is what the model half is looked up on, absent where nobody asked for it. */
export const routeDecision = (asked: Asked, state: string, siteOf: SiteOf, lists: PresetLists | undefined): RoleDecision<RouteVerdict> => {
    const { offer, roles } = asked;
    return {
        request: { state, questions: { ...(roles === undefined ? {} : { role: roleQuestion(roles, siteOf) }), ...(offer === undefined ? {} : { weight: WEIGHT }) } },
        patienceMs: PATIENCE_MS,
        read: (answers) => {
            const named = roles === undefined ? undefined : sureChoice(answers, "role");
            const weight = offer === undefined ? undefined : sureChoice(answers, "weight");
            const pick = weight === undefined || offer === undefined || lists === undefined ? undefined : pickForWeight(weight, lists, offer);
            if (weight !== undefined && pick === undefined) {
                throw new UnusableAnswerError(`read the work as ${weight}, and no model on the Low, Medium and High lists is one this chat may run`);
            }
            return {
                ...(weight === undefined ? {} : { model: { pick, token: weight } }),
                ...(named === undefined ? {} : { role: { id: roles?.find((role) => role.id === named)?.id, token: named } }),
            };
        },
    };
};
