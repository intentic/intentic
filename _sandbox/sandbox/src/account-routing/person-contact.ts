import type { PassScope } from "@intentic/sandbox-contract/sandbox-pass";
import { normalizeAddress } from "@intentic/sandbox-contract/s2s";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import type { Services } from "../composition.js";
import { type ContactRow, vouchedSandboxOf } from "../s2s/contacts/contacts-store.js";
import type { UpgradeOutcome } from "../s2s/contacts/contact-upgrade.js";
import type { S2s } from "../s2s/s2s-service.js";
import { upgradeHeldPairing } from "./messages/pairing-upgrade.js";
import { type RouteAnswer, routeClientOf, type RouteTarget } from "./route-client.js";
import { routeNeedTitle, routeSubject } from "./route-subject.js";

// REACHING A SANDBOX AS A PERSON (docs/architecture/account-routing.md): what `contacts send`, `contacts task` and a
// `--on` read do with a name that is no contact's here. The platform says which sandbox the person means by it, and it is
// reached over that person's own contact there (person-scoped), or nothing is sent and their `route` card asks for one.
// The contact is found by what someone other than the contact vouches for: the platform's answer for the name, or, with no
// answer, the exact vouched sandbox id or address the ask names; never by a name or a sandbox id the contact gave itself.

type RoutedScope = Exclude<PassScope, "report">;

export interface ReachAsk {
    readonly conversationId: string;
    readonly person: string;
    readonly sandbox: string;
    readonly scope: RoutedScope;
}

export interface ReachDeps {
    readonly s2s: Pick<S2s, "contacts" | "core">;
    // Which sandbox the person means by a name, as the platform's directory answers it (route-client.ts).
    readonly locate: (ask: Pick<ReachAsk, "person" | "sandbox" | "scope">) => Promise<RouteAnswer>;
    // compat(daemon<1.437.0): offers a pairing from before contacts, held here still, to its far side as one.
    readonly upgrade: (held: { readonly target: string; readonly person: string }) => Promise<UpgradeOutcome>;
    // Raises the person's card in the sending conversation.
    readonly needs: Pick<Services["needs"], "observe">;
    // This sandbox's own tunnel id.
    readonly self: string | undefined;
}

export type PersonReach =
    | { readonly contact: ContactRow }
    | { readonly asked: string; readonly needId: string }
    // `status`: the platform's own when it named no sandbox, 0 for a platform that could not be asked.
    | { readonly refused: string; readonly status?: number };

// A sandbox as the platform named it: its id, and where it is when that is known.
interface NamedSandbox {
    readonly sandboxId: string;
    readonly address?: string | undefined;
}

/** Whether a contact is the target the platform named: its vouched id, or the address its key was confirmed at being where the platform says. */
export const isTarget = (row: ContactRow, target: NamedSandbox, zone: string | undefined): boolean => {
    const host = target.address === undefined ? undefined : normalizeAddress(target.address);
    return vouchedSandboxOf(row, zone) === target.sandboxId || (host !== undefined && row.address === host);
};

/** The one accepted contact of a scope for a sandbox: as the platform's target names it, or by its exact vouched id or address. */
export const contactFor = async (
    s2s: Pick<S2s, "contacts" | "core">,
    scope: ContactRow["scope"],
    sandbox: NamedSandbox | string,
): Promise<ContactRow | undefined> => {
    const { zone } = s2s.core.deps;
    const matches = (await s2s.contacts.list()).filter(
        (row) =>
            row.state === "accepted" &&
            (scope.kind === "sandbox" ? row.scope.kind === "sandbox" : row.scope.kind === "person" && row.scope.person.toLowerCase() === scope.person.toLowerCase()) &&
            (typeof sandbox === "string" ? vouchedSandboxOf(row, zone) === sandbox || row.address === normalizeAddress(sandbox) : isTarget(row, sandbox, zone)),
    );
    return matches.length === 1 ? matches[0] : undefined;
};

/** Why a sandbox cannot be a contact at all, being older than contacts: its own word at its address. Undefined for one that can, or that does not answer now. */
export const tooOldForContacts = async (s2s: Pick<S2s, "core">, target: Pick<RouteTarget, "name" | "address">): Promise<string | undefined> => {
    const host = normalizeAddress(target.address);
    const resolved = host === undefined ? undefined : await s2s.core.deps.resolve(host);
    return resolved?.ok === false && resolved.code === "too_old"
        ? `${target.name} runs a build from before contacts, so nothing new is set up with it: update that sandbox, then send again.`
        : undefined;
};

// The platform's refusal, said as what to do next.
const unrouted = (answer: Extract<RouteAnswer, { ok: false }>, person: string, to: string): PersonReach => {
    if (answer.status === 0 || answer.status >= 500) {
        return { status: 0, refused: `The platform could not be asked where "${to}" is (${answer.message}). Nothing was sent.` };
    }
    const refused =
        answer.status === 409
            ? `"${to}" names more than one sandbox ${person} is in: ${answer.message}. Name one by its id.`
            : `"${to}" is not a sandbox ${person} can reach from here: ${answer.message}.`;
    return { status: answer.status, refused };
};

/** The person's contact for the sandbox they mean by a name, or their card asking for one, or why neither. */
export const reachWith = async (deps: ReachDeps, { conversationId, person, sandbox, scope }: ReachAsk): Promise<PersonReach> => {
    const located = await deps.locate({ person, sandbox, scope });
    const target = located.ok ? located.value : undefined;
    const held = await contactFor(deps.s2s, { kind: "person", person }, target ?? sandbox);
    if (held !== undefined) {
        return { contact: held };
    }
    if (!located.ok) {
        return unrouted(located, person, sandbox);
    }
    const upgraded = await deps.upgrade({ target: located.value.sandboxId, person });
    const contact = upgraded.kind === "upgraded" ? await deps.s2s.contacts.get(upgraded.contact) : undefined;
    if (contact !== undefined) {
        return { contact };
    }
    const tooOld = await tooOldForContacts(deps.s2s, located.value);
    if (tooOld !== undefined) {
        return { refused: tooOld };
    }
    const subject = routeSubject(located.value, person, [scope], deps.self);
    const need = await deps.needs.observe(conversationId, subject, routeNeedTitle(subject));
    return {
        asked: `${person} has not allowed this sandbox to act as them in ${located.value.name}: a card asks them now (need ${need.id}). Nothing was sent.`,
        needId: need.id,
    };
};

/** `reachWith` over this daemon. */
export const reachAs = (services: Pick<Services, "config" | "workspace" | "logger" | "needs" | "s2s">, ask: ReachAsk): Promise<PersonReach> =>
    reachWith(
        {
            s2s: services.s2s,
            locate: (request) => routeClientOf(services).routeTo(request),
            upgrade: (held) => upgradeHeldPairing(services, held),
            needs: services.needs,
            self: sandboxIdFromToken(services.config.connectToken),
        },
        ask,
    );
