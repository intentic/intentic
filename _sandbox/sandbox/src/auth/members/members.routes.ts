import { noteAudit } from "../../audit/audit-http.js";
import { membersContract } from "@intentic/sandbox-contract/contracts/members.contract";
import {
    type MemberSelf,
    MANAGE_RIGHTS,
    MemberRowSchema,
    memberAccess,
    peopleChangeRefusal,
    tierOf,
} from "@intentic/sandbox-contract/schemas/members";
import type { GrantedTier } from "@intentic/sandbox-contract/schemas/shared";
import { accessFolders } from "@intentic/sandbox-contract/policy/fence-paths";
import { orgMembersOnlyRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../../composition.js";
import type { OrpcContext } from "../../app-env.js";
import { refuseAccess } from "../../access/refuse-access.js";
import type { MemberGrant } from "../auth.js";
import { ensureRight, orUnavailable } from "../owner-gates.js";
import { orgAdmits } from "../../org/org-roster.js";
import { endedAnswer, revokeHeld } from "./revoke-held.js";
import { callerLands } from "../operator.js";
import { opt } from "../../opt.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { revised, staleAs } from "../../store/record-revision.js";
import { profileGrant } from "./member-row.js";

// The shared-access roster (/members): who besides the owner may reach this sandbox, and at what tier.
// Run by whoever runs people and access: the owner, Full access, or a member given People & access, who changes anyone's
// below Full access but their own and hands out only the rights they hold (sandbox-contract `peopleChangeRefusal`).

export type MembersRoutesDeps = Pick<Services, "auth" | "members" | "ownerEmail" | "wsTickets" | "mediaTickets" | "events" | "roles"> &
    Partial<Pick<Services, "orgPolicy" | "accessProfiles" | "accessRequests" | "accountConnectors" | "phoneRules">>;

// A person's request for more access was answered or withdrawn: by a grant, a removal, or the owner dismissing it. The
// owner's list and the asker's "asked" move with it.
const settleRequest = async (services: MembersRoutesDeps, email: string): Promise<void> => {
    if (services.accessRequests === undefined || (await services.accessRequests.of(email)) === undefined) {
        return;
    }
    await services.accessRequests.settle(email);
    publishRuntimeChange("access-requests");
};

// A grant as the contract parsed it, its email lowercased as the roster holds it: who, at what tier, fenced to what,
// whether email sign-in is theirs, what their conversations may spend and which AI accounts they run on. Tier is
// required: a grant is a tier decision, and a default here would be a policy nobody chose. Folders are optional, and their
// absence is the whole workspace — which is also every assistant, since which cards a person may wear is read off their
// fence (roles/role-reach.ts) rather than listed per person. Any other answer absent keeps what their row says.
type MemberGrantRequest = MemberGrant & { readonly email: string };

// The roster as a read or a write answers it: each row at the revision it is stored at, which a grant made from it names.
const rosterRows = async (services: Pick<MembersRoutesDeps, "members">) => (await services.members.list()).map(revised);

// What the audit trail keeps of a grant: the tier it made and the one it replaced, and the shape of the fence (folder
// names, no personal data), never the credentials it lists.
const grantDetails = (grant: MemberGrantRequest, previous: GrantedTier | undefined) => ({
    tier: grant.tier,
    previousRole: previous ?? "none",
    areas: grant.areas ?? "all",
    ...opt("home", grant.agents === "home" ? (grant.lands === true ? "lands" : "asks") : undefined),
    ...opt("profile", grant.profile),
    ...opt("manages", grant.manages?.join(",")),
});

// What only a maintainer is refused. The tier carries the owner's operating authority, reads every credential and drives
// every conversation, so a folder fence over it would be a line on a screen rather than a boundary; it is granted to a
// person and never through something shared; and it runs every tool. What its conversations spend is another matter: the
// AI accounts its turns run on and the connections and secrets its agents use may be narrowed like anyone's, so a person
// can manage every setting while paying only with the accounts they were given. A terminal, which a maintainer keeps,
// still reaches the whole box, so those lists are a rule for people trusted to operate it.
const maintainerRefusal = ({ areas, edit, profile, tools }: MemberGrantRequest): string | undefined => {
    if (areas !== undefined || Array.isArray(edit)) {
        return "a maintainer holds the owner's operating authority and cannot be fenced to part of the workspace";
    }
    if (profile !== undefined) {
        return "a maintainer holds the owner's operating authority, which is granted to a person and never through shared access";
    }
    return tools !== undefined && tools !== "all"
        ? "a maintainer holds the owner's operating authority and runs every tool, so its tools cannot be limited"
        : undefined;
};

// Why a grant is refused rather than one of its two answers guessed away: an access no one here may write
// (access/refuse-access.ts), or a tier that is not the one its answers make.
const grantRefusal = async (services: MembersRoutesDeps, grant: MemberGrantRequest, by: string | undefined): Promise<string | undefined> => {
    if (grant.tier === "maintainer") {
        return maintainerRefusal(grant);
    }
    const access = memberAccess(grant);
    const refused = await refuseAccess(services, { access, assistants: grant.assistants === "all" ? undefined : grant.assistants, by });
    const tier = tierOf(access);
    return refused ?? (tier === grant.tier ? undefined : `the tier does not match the access granted, which makes a ${tier}`);
};

// A grant naming a profile, read as the grant that profile makes (member-row.ts `profileGrant`): its answers replace the
// ones sent beside it. The tier sent must still be the
// tier the profile makes, as any grant's must, so a client never grants a tier it did not mean.
const resolvedGrant = async (
    services: MembersRoutesDeps,
    grant: MemberGrantRequest,
): Promise<{ readonly grant: MemberGrantRequest } | { readonly refusal: string }> => {
    if (grant.profile === undefined || grant.tier === "maintainer") {
        return { grant };
    }
    const profile = await services.accessProfiles?.get(grant.profile);
    if (profile === undefined) {
        return { refusal: `no such shared access: ${grant.profile}` };
    }
    const written = profileGrant(profile);
    if (written.tier !== grant.tier) {
        return { refusal: `the tier does not match the shared access "${profile.label ?? profile.id}", which makes a ${written.tier}` };
    }
    // Rights ride beside a profile, never in one, so the ones sent are kept.
    return { grant: { ...written, email: grant.email, emailSignIn: grant.emailSignIn, manages: grant.manages } };
};

// The roster row's answers that ride on a person's own: the AI accounts, the tool ceiling, the assistants, the profile.
// A row listing only some AI accounts takes in the ones the person connected themselves (`connected`), which are always
// theirs, as the turn's planning reads it (access/principal-chain.ts `personLimit`).
type RosterRow = Awaited<ReturnType<Services["members"]["list"]>>[number];
const rowFacts = (row: RosterRow | undefined, connected: readonly string[]): Partial<MemberSelf> => ({
    ...opt("aiAccounts", row?.aiAccounts === undefined ? undefined : [...new Set([...row.aiAccounts, ...connected])]),
    ...opt("tools", row?.tools),
    ...opt("assistants", row?.assistants === undefined ? undefined : [...row.assistants]),
    ...opt("profile", row?.profile),
});

// GET /members/self: what whoever asks may do here, as the request's own actor carries it; the owner, and the owner's own
// tools (loopback, a panel), manage everything. The AI accounts are read off the roster rather than the actor's reach,
// which carries only what a route's floor reads; a roster that cannot be read leaves them out, and
// the turn's own planning still refuses what is not theirs. Whether they have asked the owner for more rides along, so
// the editor draws "asked" rather than offering the ask again.
const selfAccess = async (
    services: Pick<MembersRoutesDeps, "members" | "accessRequests" | "accountConnectors">,
    { actor: { reach } }: Pick<OrpcContext, "actor">,
): Promise<MemberSelf> => {
    if (reach.tier === "owner") {
        return { tier: reach.tier, agents: "run", edit: "all", lands: true, manages: [...MANAGE_RIGHTS] };
    }
    const edits = reach.edits ?? "all";
    // Full access runs every part of the sandbox, so it is said whole rather than left for the editor to infer.
    const manages = reach.tier === "maintainer" ? MANAGE_RIGHTS : reach.manages;
    const email = reach.email?.toLowerCase() ?? "";
    // the list is a picker's courtesy; planning reads the roster again and refuses on its own.
    const row = (await services.members.list().catch(() => [])).find((member) => member.email.toLowerCase() === email);
    // the same courtesy; an unreadable record leaves the picker at the row's own list.
    const connected = row?.aiAccounts === undefined ? [] : ((await services.accountConnectors?.keysOf(email).catch(() => [])) ?? []);
    // an unreadable request file costs the person only the "asked" mark, never their access answer.
    const asked = await services.accessRequests?.of(email).catch(() => undefined);
    return {
        tier: reach.tier,
        agents: reach.agents ?? "run",
        edit: typeof edits === "string" ? edits : [...edits],
        ...opt("manages", manages === undefined || manages.length === 0 ? undefined : [...manages]),
        ...opt("lands", callerLands(reach) ? (true as const) : undefined),
        ...opt("areas", reach.areas === undefined ? undefined : [...reach.areas]),
        ...rowFacts(row, connected),
        ...opt("askedAt", asked?.at),
    };
};

// Who is changing the roster, as peopleChangeRefusal reads them: the person the request named, or on a daemon nobody
// signs in to, the one person at it. (2026-11-24) A request a machine credential admitted names nobody, and was read as
// the owner: a member given People & access who sent the panel token beside their own bearer (any repo process holds
// it) passed the right check as themselves and changed the roster as the owner. Undefined refuses it.
const managerOf = (services: MembersRoutesDeps, { identity }: Pick<OrpcContext, "identity">): Parameters<typeof peopleChangeRefusal>[0] | undefined => {
    if (identity !== undefined) {
        return { email: identity.email, tier: identity.tier, manages: identity.manages };
    }
    return services.auth === undefined ? { email: "", tier: "owner" } : undefined;
};

// An admin of the organisation runs its sandbox for as long as they are one (org/org-ownership.ts), so there is no row of
// theirs here to change, take away or give up.
const refuseOrgAdmin = (row: RosterRow | undefined): void => {
    if (row?.org !== undefined) {
        throw new ORPCError("FORBIDDEN", { message: `${row.email} runs this sandbox as an admin of ${row.org}: that is changed in the organisation, not here` });
    }
};

const NAMELESS_CHANGE = "A change to the people on this sandbox is a signed-in person's own: this request names nobody.";

// Refuses a request that may not make `change`: with peopleChangeRefusal's answer for the person it names, and a refusal
// of its own for a request that names nobody (`managerOf`).
const ensureChange = (services: MembersRoutesDeps, context: Pick<OrpcContext, "identity">, change: Parameters<typeof peopleChangeRefusal>[1]): void => {
    const manager = managerOf(services, context);
    const refusal = manager === undefined ? NAMELESS_CHANGE : peopleChangeRefusal(manager, change);
    if (refusal !== undefined) {
        throw new ORPCError("FORBIDDEN", { message: refusal });
    }
};

// The person a change to their own access is for: a caller the sandbox cannot name has none, and the owner's is not a
// row anyone gives up or asks to have widened.
const ownRow = ({ identity }: Pick<OrpcContext, "identity">, owners: string): string => {
    if (identity === undefined) {
        throw new ORPCError("UNAUTHORIZED", { message: "verified member required" });
    }
    if (identity.tier === "owner") {
        throw new ORPCError("BAD_REQUEST", { message: owners });
    }
    return identity.email;
};

// Who is leaving. The agent that looks after a managed phone works here for whoever carries it, and would stop with their
// access while the phone stayed locked: they agreed to being managed, and are let go of it the same way.
const leaver = async (services: Pick<MembersRoutesDeps, "phoneRules">, context: Pick<OrpcContext, "identity">): Promise<string> => {
    const email = ownRow(context, "the owner must retire the sandbox instead");
    const managed = (await services.phoneRules?.list({ manages: false, email }))?.find((phone) => phone.config.managed && phone.held?.management === "accepted");
    if (managed !== undefined) {
        throw new ORPCError("CONFLICT", {
            message: `Your phone is managed from this sandbox${managed.manager === undefined ? "" : ` by ${managed.manager}`}, so you cannot leave it yet. Ask them to let the phone go, or release it on the phone with its recovery code.`,
        });
    }
    return email;
};

// Shared-access roster, gated by the People & access right (held by the owner and Full access too). A roster this build
// cannot read is refused rather than replaced (auth.ts `fileMembersStore`), so a grant or a removal over it answers 503
// (`orUnavailable`) and leaves every socket and ticket as it was.
export const createMembersRoutes = (services: MembersRoutesDeps) => {
    const i = implement(membersContract).$context<OrpcContext>();
    const rosterRow = async (email: string) => (await services.members.list()).find((member) => member.email === email);
    const openRequests = async () => ({ requests: (await services.accessRequests?.list()) ?? [] });
    return {
        list: i.list.handler(async ({ context }) => {
            await ensureRight(services, context.headers, "people");
            // The owner rides along here since ownership is an identity fact the members file never holds; without it no
            // approver list could name the owner.
            // Undefined before first sign-in reads as a roster with no owner yet, not an error (loopback and test daemons).
            const owner = await services.ownerEmail();
            return { members: await rosterRows(services), ...(owner !== undefined ? { owner } : {}) };
        }),
        grant: i.grant.handler(async ({ input, context, errors }) => {
            await ensureRight(services, context.headers, "people");
            const resolved = await resolvedGrant(services, {
                ...input,
                email: input.email.toLowerCase(),
                ...opt("areas", input.areas === undefined ? undefined : accessFolders(input.areas)),
                ...opt("edit", Array.isArray(input.edit) ? accessFolders(input.edit) : input.edit),
            });
            if ("refusal" in resolved) {
                throw new ORPCError("BAD_REQUEST", { message: resolved.refusal });
            }
            const { grant } = resolved;
            const refusal = await grantRefusal(services, grant, context.identity?.email);
            if (refusal !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: refusal });
            }
            // A bound sandbox whose organisation keeps it to its own people grants nobody else (org/org-roster.ts): the
            // grant would be written and then never read, so it is refused where the owner can see why.
            const policy = await services.orgPolicy?.current();
            if (policy !== undefined && !orgAdmits(policy, grant.email)) {
                const { error: message, ...data } = orgMembersOnlyRefusal(policy);
                throw new ORPCError("FORBIDDEN", { message, data });
            }
            return orUnavailable(async () => {
                const before = await rosterRow(grant.email);
                refuseOrgAdmin(before);
                ensureChange(services, context, { email: grant.email, before, after: { tier: grant.tier, manages: grant.manages } });
                // Made from the row at `revision` when the grant names one. A row moved since is answered with how it
                // stands now: nothing is written, settled or revoked.
                await services.members.add(grant.email, grant, input.revision).catch(staleAs(errors.CONFLICT, MemberRowSchema));
                noteAudit({ target: grant.email, details: grantDetails(grant, before?.tier) });
                // Granting the person anything is the owner's answer to what they asked, whatever they asked.
                await settleRequest(services, grant.email);
                // A tier is frozen into an open socket/ticket; closing both re-enters the authorizer with the new tier. A
                // media ticket names a file the new tier may no longer reach.
                const ended = await revokeHeld(services, grant.email, before?.tier);
                return { members: await rosterRows(services), ...endedAnswer(ended) };
            });
        }),
        revoke: i.revoke.handler(async ({ input, context }) => {
            await ensureRight(services, context.headers, "people");
            const email = input.email.toLowerCase();
            return orUnavailable(async () => {
                const before = await rosterRow(email);
                refuseOrgAdmin(before);
                ensureChange(services, context, { email, before });
                await services.members.remove(email);
                noteAudit({ target: email });
                await settleRequest(services, email);
                const ended = await revokeHeld(services, email, before?.tier);
                return { members: await rosterRows(services), ...endedAnswer(ended) };
            });
        }),
        self: i.self.handler(({ context }) => selfAccess(services, context)),
        leave: i.leave.handler(async ({ context }) => {
            const email = await leaver(services, context);
            return orUnavailable(async () => {
                const before = await rosterRow(email.toLowerCase());
                refuseOrgAdmin(before);
                // Normalized: the roster holds lowercase, but identity carries Google's claim as sent; raw form hits no row.
                await services.members.remove(email.toLowerCase());
                await settleRequest(services, email);
                await revokeHeld(services, email, before?.tier);
                return { ok: true as const };
            });
        }),
        // What people on the roster ask for, and the list of it (members/access-requests.ts). Asking is every member's own,
        // a guest's included; reading and dismissing is for whoever runs people and access, beside the roster a grant
        // answers them on.
        ask: i.ask.handler(async ({ input, context }) => {
            const email = ownRow(context, "the owner already holds every access here");
            if (services.accessRequests === undefined) {
                throw new ORPCError("SERVICE_UNAVAILABLE", { message: "this sandbox cannot take requests for access" });
            }
            await services.accessRequests.ask(email, input, Date.now());
            publishRuntimeChange("access-requests");
            return selfAccess(services, context);
        }),
        requests: i.requests.handler(async ({ context }) => {
            await ensureRight(services, context.headers, "people");
            return openRequests();
        }),
        dismissRequest: i.dismissRequest.handler(async ({ input, context }) => {
            await ensureRight(services, context.headers, "people");
            await settleRequest(services, input.email.toLowerCase());
            return openRequests();
        }),
    };
};
