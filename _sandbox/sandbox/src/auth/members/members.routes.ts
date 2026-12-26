import { noteAudit } from "../../audit/audit-http.js";
import { membersContract } from "@intentic/sandbox-contract/contracts/members.contract";
import {
    accessRefusal,
    type MemberSelf,
    MANAGE_RIGHTS,
    MemberRowSchema,
    memberAccess,
    peopleChangeRefusal,
    tierOf,
} from "@intentic/sandbox-contract/schemas/members";
import type { GrantedTier } from "@intentic/sandbox-contract/schemas/shared";
import { STALE_WRITE } from "@intentic/sandbox-contract/schemas/revisions";
import { orgMembersOnlyRefusal } from "@intentic/sandbox-contract/policy/org-locks";
import { implement, ORPCError } from "@orpc/server";
import type { Services } from "../../composition.js";
import type { OrpcContext } from "../../app-env.js";
import { assistantsRefusal, givenRoleRefusal, type RoleReachDeps, reachableRoles } from "../../roles/role-reach.js";
import { profileGrant } from "../../access/profile-grant.js";
import type { MemberGrant } from "../auth.js";
import { ensureRight, orUnavailable } from "../owner-gates.js";
import { orgAdmits } from "../../org/org-roster.js";
import { revokeHeld } from "./revoke-held.js";
import { callerLands } from "../operator.js";
import { opt } from "../../opt.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { revised, StaleRevision, staleCurrent } from "../../store/record-revision.js";

// The shared-access roster (/members): who besides the owner may reach this sandbox, and at what tier.
// Run by whoever runs people and access: the owner, Full access, or a member given People & access, who changes anyone's
// below Full access but their own and hands out only the rights they hold (sandbox-contract `peopleChangeRefusal`).

export type MembersRoutesDeps = Pick<Services, "auth" | "members" | "ownerEmail" | "wsTickets" | "mediaTickets" | "events" | "roles" | "areas"> &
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
// required: a grant is a tier decision, and a default here would be a policy nobody chose. Areas are optional, and their
// absence is the whole workspace — which is also every assistant, since which cards a person may wear is read off their
// fence (roles/role-reach.ts) rather than listed per person. Any other answer absent keeps what their row says.
type MemberGrantRequest = MemberGrant & { readonly email: string };

// The roster as a read or a write answers it: each row at the revision it is stored at, which a grant made from it names.
const rosterRows = async (services: Pick<MembersRoutesDeps, "members">) => (await services.members.list()).map(revised);

// What the audit trail keeps of a grant: the tier it made and the one it replaced, and the shape of the fence (area ids
// are the owner's own names, no personal data), never the credentials it lists.
const grantDetails = (grant: MemberGrantRequest, previous: GrantedTier | undefined) => ({
    tier: grant.tier,
    previousRole: previous ?? "none",
    areas: grant.areas ?? "all",
    ...opt("home", grant.agents === "home" ? (grant.lands === true ? "lands" : "asks") : undefined),
    ...opt("profile", grant.profile),
    ...opt("manages", grant.manages?.join(",")),
});

// The refusals an access makes on its face, in the order a reader fixes them: a writer named with nowhere to write (what
// an editor that predates `edit` sends), an access no grant could make (chatting with no area, editing outside what they
// see), and a tier that is not the one the access makes. For each, the grant is refused rather than one of its two
// answers guessed away: an absent area list resolves to the whole workspace, which is not a narrower grant of a tier
// but a different one nobody chose.
const accessRefused = (grant: MemberGrantRequest): string | undefined => {
    const access = memberAccess(grant);
    if (grant.tier === "writer" && access.edit === "none") {
        return "a writer needs at least one area to write in";
    }
    if (grant.tier === "guest" && access.agents === "chat" && (grant.areas?.length ?? 0) === 0) {
        return "a guest needs at least one area: the assistants that work there are the ones it speaks through";
    }
    const refused = accessRefusal(access);
    if (refused !== undefined) {
        return refused;
    }
    const tier = tierOf(access);
    return tier === grant.tier ? undefined : `the tier does not match the access granted, which makes a ${tier}`;
};

// Why a fence cannot be written, or undefined when it can. Every area named exists, since a row pointing at an area
// nobody wrote resolves to a fence admitting nothing, and somebody would have to guess whether that was intended.
// A maintainer is not fenceable: the tier carries the owner's operating authority, reads every credential and drives
// every conversation, so a folder fence over it would be a line on a screen rather than a boundary.
const areaRefusal = async (services: Pick<Services, "areas">, grant: MemberGrantRequest): Promise<string | undefined> => {
    const editing = grant.edit === undefined || grant.edit === "all" ? [] : grant.edit;
    if (grant.areas === undefined && editing.length === 0) {
        return undefined;
    }
    if (grant.tier === "maintainer") {
        return "a maintainer holds the owner's operating authority and cannot be fenced to part of the workspace";
    }
    const known = new Set((await services.areas.list()).map((area) => area.id));
    const missing = [...new Set([...(grant.areas ?? []), ...editing])].filter((id) => !known.has(id));
    return missing.length === 0 ? undefined : `no such area: ${missing.join(", ")}`;
};

// A maintainer operates the box as the owner does, which is granted to a person and never through a shared profile, and
// runs every tool. What its conversations spend is another matter: the AI accounts its turns run on and the connections
// and secrets its agents use may be narrowed like anyone's, so a person can manage every
// setting while paying only with the accounts they were given. Those lists hold every turn worked for them; a terminal,
// which a maintainer keeps, still reaches the whole box, so they are a rule for people trusted to operate it.
const reachRefusal = (grant: Pick<MemberGrantRequest, "tier" | "tools" | "profile">): string | undefined => {
    if (grant.tier !== "maintainer") {
        return undefined;
    }
    if (grant.profile !== undefined) {
        return "a maintainer holds the owner's operating authority, which is granted to a person and never through shared access";
    }
    return grant.tools !== undefined && grant.tools !== "all"
        ? "a maintainer holds the owner's operating authority and runs every tool, so its tools cannot be limited"
        : undefined;
};

// A grant naming a profile, read as the grant that profile writes (access/profile-grant.ts): its answers replace the
// ones sent beside it, so a row holding a profile always says what the profile says. The tier sent must still be the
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

// Why a guest's fence cannot be granted even though its areas exist: no card works in the folders it names. A guest
// reaches nothing but its assistants, so such a grant would sign somebody in to a chat that answers nothing.
// Checked only for a chatting guest: every other tier, and a home-only guest whose home is the one it talks to, has
// business in a workspace with no card homed in its folders.
const guestReachRefusal = async (services: RoleReachDeps, grant: MemberGrantRequest): Promise<string | undefined> => {
    const listed = grant.assistants === "all" ? undefined : grant.assistants;
    if (grant.agents === "home") {
        return givenRoleRefusal(services, listed);
    }
    const assistants = await assistantsRefusal(services, grant.areas, listed);
    if (assistants !== undefined) {
        return assistants;
    }
    if (grant.tier !== "guest" || memberAccess(grant).agents !== "chat") {
        return undefined;
    }
    const reached = await reachableRoles(services, grant.areas, listed);
    return reached.length > 0
        ? undefined
        : "no assistant works in those areas, so a guest fenced to them would have nobody to talk to; give an assistant a starting folder inside one, or fence the guest to an area that already has one";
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

// GET /members/self: what the signed-in person may do here, as the request's own identity carries it; the owner, and a
// caller the sandbox cannot name (loopback, a panel), manage everything. The AI accounts are read off the roster rather
// than the identity, which carries only what a route's floor reads; a roster that cannot be read leaves them out, and
// the turn's own planning still refuses what is not theirs. Whether they have asked the owner for more rides along, so
// the editor draws "asked" rather than offering the ask again.
const selfAccess = async (
    services: Pick<MembersRoutesDeps, "members" | "accessRequests" | "accountConnectors">,
    { identity }: Pick<OrpcContext, "identity">,
): Promise<MemberSelf> => {
    if (identity === undefined || identity.tier === "owner") {
        return { tier: identity?.tier ?? "owner", agents: "run", edit: "all", lands: true, manages: [...MANAGE_RIGHTS] };
    }
    const edits = identity.edits ?? "all";
    // Full access runs every part of the sandbox, so it is said whole rather than left for the editor to infer.
    const manages = identity.tier === "maintainer" ? MANAGE_RIGHTS : identity.manages;
    const email = identity.email.toLowerCase();
    // the list is a picker's courtesy; planning reads the roster again and refuses on its own.
    const row = (await services.members.list().catch(() => [])).find((member) => member.email.toLowerCase() === email);
    // the same courtesy; an unreadable record leaves the picker at the row's own list.
    const connected = row?.aiAccounts === undefined ? [] : ((await services.accountConnectors?.keysOf(email).catch(() => [])) ?? []);
    // an unreadable request file costs the person only the "asked" mark, never their access answer.
    const asked = await services.accessRequests?.of(email).catch(() => undefined);
    return {
        tier: identity.tier,
        agents: identity.agents ?? "run",
        edit: typeof edits === "string" ? edits : [...edits],
        ...opt("manages", manages === undefined || manages.length === 0 ? undefined : [...manages]),
        ...opt("lands", callerLands(identity) ? (true as const) : undefined),
        ...opt("areas", identity.areas === undefined ? undefined : [...identity.areas]),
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
            const resolved = await resolvedGrant(services, { ...input, email: input.email.toLowerCase() });
            if ("refusal" in resolved) {
                throw new ORPCError("BAD_REQUEST", { message: resolved.refusal });
            }
            const { grant } = resolved;
            // The free refusal first, then the two that read a manifest; reach last, since it needs both of them.
            const refusal = accessRefused(grant) ?? reachRefusal(grant) ?? (await areaRefusal(services, grant)) ?? (await guestReachRefusal(services, grant));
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
                try {
                    await services.members.add(grant.email, grant, input.revision);
                } catch (error) {
                    if (error instanceof StaleRevision) {
                        throw errors.CONFLICT({ data: { reason: STALE_WRITE, ...opt("current", staleCurrent(error, MemberRowSchema)) } });
                    }
                    throw error;
                }
                noteAudit({ target: grant.email, details: grantDetails(grant, before?.tier) });
                // Granting the person anything is the owner's answer to what they asked, whatever they asked.
                await settleRequest(services, grant.email);
                // A tier is frozen into an open socket/ticket; closing both re-enters the authorizer with the new tier. A
                // media ticket names a file the new tier may no longer reach.
                revokeHeld(services, grant.email);
                return { members: await rosterRows(services) };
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
                revokeHeld(services, email);
                return { members: await rosterRows(services) };
            });
        }),
        self: i.self.handler(({ context }) => selfAccess(services, context)),
        leave: i.leave.handler(async ({ context }) => {
            const email = await leaver(services, context);
            return orUnavailable(async () => {
                refuseOrgAdmin(await rosterRow(email.toLowerCase()));
                // Normalized: the roster holds lowercase, but identity carries Google's claim as sent; raw form hits no row.
                await services.members.remove(email.toLowerCase());
                await settleRequest(services, email);
                revokeHeld(services, email);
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
