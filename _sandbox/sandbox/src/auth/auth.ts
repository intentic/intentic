import type { AccessProfile } from "@intentic/sandbox-contract/schemas/access-profiles";
import type { AgentAccess, CredentialReach, EditScope, ManageRight } from "@intentic/sandbox-contract/schemas/members";
import type { Reach } from "./actor.js";
import { type ToolCeiling, ToolCeilingSchema } from "@intentic/sandbox-contract/schemas/tool-ceiling";
import { entryId } from "@intentic/sandbox-contract/schemas/internal";
import type { GrantedTier } from "@intentic/sandbox-contract/schemas/shared";
import type { ProofMethod } from "@intentic/sandbox-contract/schemas/system";
import {
    accessRefusal,
    AgentAccessSchema,
    AiAccountKeySchema,
    CredentialReachSchema,
    EditScopeSchema,
    ManageRightSchema,
    memberAccess,
    tierOf,
} from "@intentic/sandbox-contract/schemas/members";
import { EMAIL_SIGN_IN_OFF } from "@intentic/sandbox-contract/schemas/system";
import { GrantedTierSchema, tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { isIdentityAssertion } from "@intentic/sandbox-contract/identity-assertion";
import { isOwnerTicket } from "@intentic/sandbox-contract/owner-ticket";
import { sandboxIdFromToken } from "@intentic/sandbox-contract/tunnel-ids";
import { z } from "zod";
import { at as atPath, rename } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { ManifestUnreadableError } from "../store/json-file.js";
import { openDocument } from "../store/open-document.js";
import { holdsAt } from "../store/record-revision.js";
import { tokenEquals } from "./token-equals.js";
import { heldRow, memberRow } from "./members/member-row.js";
import { memberCaller, sameEmail } from "./members/member-caller.js";
import type { DeviceKey } from "@intentic/sandbox-contract/policy/session-proof";
import type { Presented, SessionProofs } from "./proofs/session-proof.js";
import type { Listener } from "./proofs/listener.js";
import { assertChannel, meetsPasskeyPolicy } from "./proofs/proof-methods.js";
import type { AssertionVerifier } from "./platform/platform-proofs.js";

export interface VerifiedIdentity {
    readonly email: string;
    // Display profile from the same token, shown to other members via presence; never used for authorization.
    readonly name?: string;
    readonly picture?: string;
}

// An identity plus how the bearer proved it: what a session is minted from and what the require-passkey policy reads.
// `credentialId` names the passkey a proof came from, so removing that passkey ends every session it opened.
export interface Proof extends VerifiedIdentity {
    readonly methods: readonly ProofMethod[];
    readonly credentialId?: string;
    // The bearer was a session this daemon minted, not a fresh sign-in: what the audit trail tells a renewal by.
    readonly renewal?: true;
    // The device key a session is bound to, or is to be: a request with it needs a proof the key signed.
    readonly key?: DeviceKey;
}

// Verifies a Google ID token and returns its identity; throws on any signature/issuer/audience/email failure.
export type IdTokenVerifier = (idToken: string) => Promise<VerifiedIdentity>;

// What a bind writes beside the email: whether the owner may open this sandbox with the platform's identity assertion,
// true when they bound with one (they sign in by email, so it is the only way the platform can let them back in).
export interface OwnerWriteOptions {
    readonly emailSignIn?: boolean;
}

// Persists the sandbox's single owner email (trust-on-first-use); a JSON file by default, injected in tests.
export interface OwnerStore {
    read(): Promise<string | undefined>;
    write(email: string, options?: OwnerWriteOptions): Promise<void>;
    // Whether the bound owner may sign in with the platform's identity assertion. Absent from a store that cannot say,
    // which reads as no: an owner who bound with Google is never opened by the platform's word alone.
    emailSignIn?(): Promise<boolean>;
}

// `emailSignIn` was added 2026-10-12, optional: a file written before it is an owner who bound with Google.
const OwnerFileSchema = z.object({ email: z.string(), emailSignIn: z.boolean().optional() });

// On the history volume, off the workspace every turn writes: who owns the sandbox is the daemon's to decide, never a file
// a member's agent could edit. Until 2026-10-06 it sat at `.intentic/identity/owner.json`; identity-off-workspace.ts
// brings it over.
export const ownerDocument = defineDocument({
    root: "history",
    path: "identity/owner.json",
    // Who owns this sandbox, who else may reach it and at what tier, and the hashed control tokens programs present:
    // the daemon's to decide, so kept off the workspace every turn writes (auth/members/identity-off-workspace.ts moved
    // them from `.intentic/identity/` on 2026-10-06). An access list that traveled would let a source sandbox hand
    // itself the target's ownership, and a token authenticates against the sandbox that minted it.
    portability: "identity",
    note: "The target is bound by its own owner's first sign-in.",
    schema: OwnerFileSchema,
});

// The reason a refused request gives when the owner file is what stands in the way: nobody can sign in until a person
// on the host moves it aside. Machine-readable, so a client can say so instead of asking for another sign-in; nothing
// else about the file is told to a caller who has not signed in.
export const OWNER_UNREADABLE = "owner-unreadable";

// The owner file exists and this build cannot read it. Fail-closed: reading it as absent would let the next identity to
// arrive bind the sandbox.
export class OwnerUnreadableError extends Error {
    readonly reason = OWNER_UNREADABLE;
    readonly detail: string;
    constructor(detail: string) {
        super(`the sandbox owner file could not be read (${detail}), so nobody is recognized as owner until it is fixed`);
        this.name = "OwnerUnreadableError";
        this.detail = detail;
    }
}

// What a person on the machine that runs the sandbox types to get back in: `ic` names a sandbox by the slug its connect
// token hashes to, the same id this daemon derives from it.
export const ownerResetCommand = (connectToken: string): string => `ic sandbox reset-owner ${sandboxIdFromToken(connectToken) ?? "<slug>"}`;

// On the daemon's JSON substrate like every other manifest: this file decides who may drive the sandbox.
// An atomic rename prevents a read landing mid-write from seeing an empty owner and treating the next identity as
// first; an owner file that exists but cannot be read throws, since "no owner" would let the next identity bind.
export const fileOwnerStore = (path: string): OwnerStore => {
    const file = openDocument<typeof ownerDocument, { readonly email?: string; readonly emailSignIn?: boolean }>(ownerDocument, path, {
        fallback: () => ({}),
        onUnreadable: "refuse",
    });
    const current = async (): Promise<{ readonly email?: string; readonly emailSignIn?: boolean }> => {
        const state = await file.state();
        if (state.unreadable) {
            throw new OwnerUnreadableError(state.detail);
        }
        return state.value;
    };
    return {
        read: async () => (await current()).email,
        write: async (email, options = {}) => {
            await file.update(() => (options.emailSignIn === true ? { email, emailSignIn: true } : { email }));
        },
        emailSignIn: async () => (await current()).emailSignIn === true,
    };
};

// The additional authorized identities beyond the owner and the tier each was granted, stored as
// {members:[{email,tier,areas?}]} (`role` until 2026-11-18, renamed on read).
// The owner is never listed here; the daemon enforces shared access, the platform only mirrors these grants. Folders
// are the daemon's alone: what of this workspace a person reaches is a fact about this workspace's folders, never
// mirrored.
export interface Member {
    readonly email: string;
    // The tier the rest of the row makes (sandbox-contract `tierOf`), kept in step by every write.
    readonly tier: GrantedTier;
    // The folders of the workspace this person reaches (sandbox-contract `accessFolder`), and with them which role cards
    // they may wear (roles/role-reach.ts). Absent means the whole workspace; empty means nothing at all. Never absent on a
    // guest row.
    readonly areas?: readonly string[];
    // Whether their conversations run agents, and where they change files by hand; absent, what the tier meant
    // (sandbox-contract `memberAccess`).
    readonly agents?: AgentAccess;
    readonly edit?: EditScope;
    // A home-only person's answer to whether their home lands its work by itself, which is also whether they may land
    // it (sandbox-contract `landsHere`). Absent is no; never on any other row.
    readonly lands?: true;
    // Whether the platform's identity assertion opens this sandbox for them (they sign in with an email code), which the
    // owner decides per person. Absent means no: Google, a passkey or a recovery code are their only ways in.
    readonly emailSignIn?: boolean;
    // The capabilities and secrets their conversations may spend (secrets/credential-reach.ts). Absent means every one,
    // which is what a row written before it meant; never on a maintainer, who reads every credential.
    readonly credentials?: CredentialReach;
    // The AI accounts their conversations may run on, keyed as the contract's `aiAccountKey` (agent/run/decide/
    // account-reach.ts). Absent means every one, which is what a row written before it meant; never on a maintainer.
    readonly aiAccounts?: readonly string[];
    // The most their conversations' tools may be (access/principal-chain.ts). Absent is no limit; never on a maintainer.
    readonly tools?: ToolCeiling;
    // A chatting guest's assistants, by role id, inside the ones their folders hold (roles/role-reach.ts).
    // Absent is every one their folders hold.
    readonly assistants?: readonly string[];
    // The access profile the answers above are read from. Absent is answers of the row's own.
    readonly profile?: string;
    // The parts of the sandbox they run besides their own work (sandbox-contract `ManageRightSchema`). Absent is none;
    // never on a maintainer, who runs every part, nor on a guest.
    readonly manages?: readonly ManageRight[];
    // The organisation this person runs the sandbox for, as one of its admins: a row read off its policy
    // (org/org-ownership.ts), never one stored or granted.
    readonly org?: string;
}

// What a grant decides, in the shape both the store and the route pass it around in. `emailSignIn` and `credentials`
// absent keep what the row already says, so a re-grade from an editor that predates them never drops a way in or widens
// what a person's conversations may spend; `credentials: "all"` is how a grant lifts a reach.
export interface MemberGrant {
    readonly tier: GrantedTier;
    readonly areas?: readonly string[] | undefined;
    readonly agents?: AgentAccess | undefined;
    readonly edit?: EditScope | undefined;
    readonly lands?: boolean | undefined;
    readonly emailSignIn?: boolean | undefined;
    readonly credentials?: CredentialReach | "all" | undefined;
    readonly aiAccounts?: readonly string[] | "all" | undefined;
    readonly tools?: ToolCeiling | "all" | undefined;
    readonly assistants?: readonly string[] | "all" | undefined;
    // The profile whose answers these are; absent unlinks the row (sandbox-contract MemberGrantSchema).
    readonly profile?: string | undefined;
    // The rights to write; absent keeps the row's (sandbox-contract MemberGrantSchema).
    readonly manages?: readonly ManageRight[] | undefined;
}

export interface MembersStore {
    list(): Promise<Member[]>;
    // Upsert: granting an email that already holds access re-grades its tier, and replaces its folders. With `base`, only
    // while their row is still at that revision (store/record-revision.ts), checked in the same update as the write.
    add(email: string, grant: MemberGrant, base?: string): Promise<void>;
    remove(email: string): Promise<void>;
    // Throws ManifestUnreadableError over a roster this build cannot read, which `list` reads as nobody: for whoever is about
    // to take something away because somebody is not on it. Absent, the roster can always be read.
    requireReadable?(): Promise<void>;
}

// Folders ride on any row, since where a person may look is a question independent of what they may do there — except
// on a writer and on a guest, where they ARE the question: a writer's fence is the folders it may change, and a guest's
// is the only thing deciding which cards it may speak through.
// Both refusals are enforced here rather than only at the route, because the roster file is hand-editable: a malformed
// row is skipped by the store, so a fenceless writer or guest row costs that person their access instead of handing
// them the unfenced workspace — and every card in it — their absent folder list would otherwise resolve to.
const MemberSchema = z
    .object({
        email: z.string(),
        tier: GrantedTierSchema,
        areas: z.array(z.string().min(1)).optional(),
        // Added 2026-10-12, optional: a row written before it is a person who signs in with Google.
        emailSignIn: z.boolean().optional(),
        // Added 2026-10-13, optional: a row written before it reaches every credential, as it did then.
        credentials: CredentialReachSchema.optional(),
        // Added 2026-10-26, optional: a row written before it runs on every AI account, as it did then.
        aiAccounts: z.array(AiAccountKeySchema).optional(),
        // Added 2026-10-13, optional: a row written before them reads as its tier meant (sandbox-contract `memberAccess`).
        agents: AgentAccessSchema.optional(),
        edit: EditScopeSchema.optional(),
        // Added 2026-10-22, optional: a row written before it is nobody whose work lands by itself.
        lands: z.literal(true).optional(),
        // Added 2026-10-26, optional: a row written before them has no tool ceiling, every assistant its folders hold, and
        // answers of its own.
        tools: ToolCeilingSchema.optional(),
        assistants: z.array(entryId).optional(),
        profile: entryId.optional(),
        // Added 2026-10-29, optional: a row written before it runs no part of the sandbox beyond its own work.
        manages: z.array(ManageRightSchema).optional(),
    })
    .refine((member) => accessRefusal(memberAccess(member)) === undefined && tierOf(memberAccess(member)) === member.tier, {
        message: "a row's access must be one a grant could write, and its tier the one that access makes",
    });
const MembersFileSchema = z.object({ members: z.array(z.unknown()) });

// The shape a grant writes. The file schema above checks only the frame, so one bad row is skipped rather than fatal.
// On the history volume beside the owner file, for the same reason: a roster in the workspace let any member's turn grant
// its person a tier. Until 2026-10-06 it sat at `.intentic/identity/members.json`.
export const membersDocument = defineDocument({
    root: "history",
    path: "identity/members.json",
    portability: "identity",
    note: "Re-invite collaborators from the Access tab, a grant is the platform's record, and the target enforces its own copy.",
    schema: z.object({ members: z.array(MemberSchema) }),
    // 2026-11-18: a row's tier was stored as `role` until personas were renamed roles.
    history: [atPath("members.*", rename("role", "tier"))],
});

export { memberRow };

// Same substrate as the owner store; the per-file update queue lets two grants landing together both survive instead of
// one erasing the other.
// One malformed entry is skipped so the rest keep access; a file that isn't a members file at all reads as nobody, and
// is refused rather than set aside by a grant or a removal (ManifestUnreadableError), since replacing it would drop
// every other member's access for good.
// `profiles` is what the rows holding a shared access are read through (member-row.ts `heldRow`), a write's revision and
// the answers it keeps included; without it (a caller that only takes people off), rows read as stored.
export const fileMembersStore = (path: string, profiles?: { readonly list: () => Promise<readonly AccessProfile[]> }): MembersStore => {
    const file = openDocument<typeof membersDocument, { readonly members: readonly Member[] }>(membersDocument, path, {
        lenient: (raw) => {
            const parsed = MembersFileSchema.safeParse(raw);
            if (!parsed.success) {
                return undefined;
            }
            return {
                members: parsed.data.members.flatMap((entry) => {
                    const member = MemberSchema.safeParse(entry).data;
                    return member === undefined ? [] : [member];
                }),
            };
        },
        fallback: () => ({ members: [] }),
        onUnreadable: "refuse",
    });
    const reader = async (): Promise<(row: Member) => Member> => {
        const named = await profiles?.list();
        return named === undefined ? (row) => row : (row) => heldRow(row, named);
    };
    const requireReadable = async (): Promise<void> => {
        const roster = await file.state();
        if (roster.unreadable) {
            throw new ManifestUnreadableError(path, roster.detail);
        }
    };
    return {
        list: async () => {
            const [{ members }, read] = await Promise.all([file.read(), reader()]);
            return members.map(read);
        },
        add: async (email, grant, base) => {
            const read = await reader();
            await file.update((current) => {
                const previous = current.members.filter((member) => member.email === email).map(read)[0];
                holdsAt(previous, base);
                return { members: [...current.members.filter((member) => member.email !== email), memberRow(email, grant, previous)] };
            });
        },
        remove: async (email) => {
            // Over a roster this build cannot read, a removal would find nobody to remove, write nothing and answer as if
            // done, and the person would be back the moment the file was fixed: refused like a grant.
            await requireReadable();
            await file.update((current) => {
                const kept = current.members.filter((member) => member.email !== email);
                return kept.length === current.members.length ? current : { members: kept };
            });
        },
        requireReadable,
    };
};

// Identity verified but not allowed for this sandbox, mapped to 403 (vs 401 for an authentication failure). `reason` is
// machine-readable for the refusals a client acts on (sandbox-contract EMAIL_SIGN_IN_OFF), answered beside the message.
export class ForbiddenError extends Error {
    constructor(
        message: string,
        readonly reason?: string,
    ) {
        super(message);
    }
}

// Identity verified and allowed, but this sandbox requires a passkey and the proof carries none; mapped to 428.
// `enrolled` tells the browser whether to ask for the passkey the caller holds or to walk them through adding their
// first.
export class PasskeyRequiredError extends Error {
    constructor(readonly enrolled: boolean) {
        super(enrolled ? "this sandbox requires your passkey" : "this sandbox requires a passkey; add one to continue");
    }
}

// Extract the bearer token from an Authorization header (empty string when absent/malformed).
export const bearerFrom = (header: string | undefined): string => (header?.startsWith("Bearer ") ? header.slice(7) : "");

export { tokenEquals } from "./token-equals.js";

// A verified identity plus the trust tier it holds here, what every authorized request acts as.
// Role is resolved fresh on each authorize (owner + members re-read), so a re-grade applies on the very next request.
export interface Caller extends VerifiedIdentity, Reach {
    readonly email: string;
    readonly name?: string;
}

// What authorize() hands the middleware: the caller and the proof behind them, so a session renewal keeps its methods
// and a passkey registration can upgrade the session that asked for it.
export interface ProvenCaller extends Caller, Proof {}

// What the passkey routes need of the roster: whether the policy is on, and whether a given person holds a passkey.
export interface PasskeyPolicy {
    readonly required: () => Promise<boolean>;
    readonly enrolled: (email: string) => Promise<boolean>;
    // Whether the passkey a session came from still exists; a removed one ends the sessions it opened.
    readonly exists: (credentialId: string) => Promise<boolean>;
}

export interface AuthorizeOptions extends Presented {
    // The two registration routes: a proof with no passkey may pass the policy there, but only for an identity that
    // holds none yet. With one held, only that passkey opens the door, so a stolen Google account cannot add its own.
    readonly enrolment?: boolean;
}

export interface Authorizer {
    // Verifies a bearer (session or Google ID token) and enforces access; the first request binds its email as owner
    // (TOFU) and must be a fresh Google proof, never a session.
    // A connectToken must accompany that first bind; an expectedOwner must match it. Throws on failure: the daemon maps
    // ForbiddenError to 403, PasskeyRequiredError to 428, else 401.
    authorize(bearer: string, firstBind: string | undefined, options?: AuthorizeOptions): Promise<ProvenCaller>;
    // Enforces access for a proof this daemon verified itself with no bearer (a passkey assertion, a recovery code):
    // the roster and the policy, never first-bind, since no passkey can exist before an owner does.
    authorizeProven(proof: Proof): Promise<ProvenCaller>;
    // Verifies the bearer and asserts the caller is the bound owner, not merely a member; throws otherwise. `presented`
    // here and below is what came with the bearer (proofs/session-proof.ts).
    authorizeOwner(bearer: string, presented?: Presented): Promise<void>;
    // The account-deletion endpoint's idempotent check; usable even after access is disabled, to disable it again.
    authorizeRetirement(bearer: string, presented?: Presented): Promise<void>;
    // Who a session of this daemon's belongs to now, for netd to serve files to while this daemon is busy or gone
    // (workspace/filesd/files-grants.ts): all that `authorize` asks of a session but the proof its device signs for each
    // request, which netd asks for itself where the answer names a `key`. Any other bearer throws, a first sign-in's too.
    authorizeSession(bearer: string, listener: Listener): Promise<ProvenCaller>;
    // The recovery-code door: the bearer must be the owner, and the policy is not asked, since this is how an owner
    // with no passkey left gets back to registering one.
    authorizeRecovery(bearer: string, presented?: Presented): Promise<ProvenCaller>;
}

// The highest revokable grant carries the owner's operating authority, but ownership stays a separate fact.
// Only authorizeOwner can change the roster or retire the sandbox; a maintainer can be revoked but never revoke or
// replace the owner.
export const authorizeMaintainer = async (authorizer: Authorizer, bearer: string, presented?: Presented): Promise<void> => {
    const caller = await authorizer.authorize(bearer, undefined, presented);
    if (!tierAtLeast(caller.tier, "maintainer")) {
        throw new ForbiddenError("not a sandbox maintainer");
    }
};

// Whether this person holds the operating tier right now: the bound owner, or a maintainer on the roster. Read fresh on
// every ask, like authorize, so a removal or a re-grade answers no on the very next one.
export const operatesSandbox =
    (owner: Pick<OwnerStore, "read">, members: Pick<MembersStore, "list">) =>
    async (email: string): Promise<boolean> => {
        const bound = await owner.read();
        if (bound !== undefined && sameEmail(bound, email)) {
            return true;
        }
        return (await members.list()).some((member) => sameEmail(member.email, email) && tierAtLeast(member.tier, "maintainer"));
    };

export const createAuthorizer = (deps: {
    readonly verify: IdTokenVerifier;
    // Local verify for daemon-minted sessions (no JWKS round trip); optional for a session-less composition.
    readonly session?: (bearer: string) => Promise<Proof>;
    // What a session bound to a device's key is held to; required wherever sessions are, since one bound to a key and
    // checked against nothing would open to whoever holds the token. Absent, every bound session is refused.
    readonly sessionProofs?: SessionProofs;
    // The require-passkey policy and roster of passkeys; optional for a composition with no passkey routes.
    readonly passkeys?: PasskeyPolicy;
    readonly owner: OwnerStore;
    readonly members: MembersStore;
    readonly connectToken?: string;
    // The account this sandbox was created under; when set, first-bind must match it, not just hold the token.
    readonly expectedOwner?: string;
    // Permanent account-deletion marker; optional for direct/test compositions, always supplied in production.
    readonly browserAccess?: { readonly enabled: () => Promise<boolean> };
    // The platform's owner ticket as sign-in proof on hosted machines; satisfies the connect-token gate by itself.
    readonly ownerTicket?: (bearer: string) => VerifiedIdentity | undefined;
    // The platform's identity assertion as sign-in proof (method `email`); absent where the daemon cannot learn the key.
    readonly identityAssertion?: AssertionVerifier | undefined;
    // A hosted machine, which the platform holds already: its assertion opens the sandbox for the owner and anyone on the
    // roster, as its owner ticket does, and satisfies the connect-token gate. Elsewhere an assertion opens it only for an
    // owner who bound with one and for members the owner opted in, so the platform's word alone never opens a sandbox
    // for someone who signs in with Google there.
    readonly assertionsForAnyone?: boolean | undefined;
}): Authorizer => {
    const requireBrowserAccess = async (): Promise<void> => {
        if (deps.browserAccess !== undefined && !(await deps.browserAccess.enabled())) {
            throw new Error("browser access has been removed");
        }
    };
    // The platform's identity assertion as a proof, or undefined for every other bearer.
    const assertionProof = async (bearer: string): Promise<Proof | undefined> => {
        if (!isIdentityAssertion(bearer)) {
            return undefined;
        }
        if (deps.identityAssertion === undefined) {
            throw new Error("this sandbox does not accept the platform's identity assertion");
        }
        return { ...(await deps.identityAssertion(bearer)), methods: ["email"] };
    };
    // The daemon's own session a bearer names, as far as it stands without the request it came with; undefined for a bearer
    // that is none.
    const standingSession = async (bearer: string, listener: Listener): Promise<Proof | undefined> => {
        const session = deps.session === undefined ? undefined : await deps.session(bearer).catch(() => undefined);
        if (session?.credentialId !== undefined && deps.passkeys !== undefined && !(await deps.passkeys.exists(session.credentialId))) {
            throw new Error("the passkey this session came from has been removed");
        }
        if (session !== undefined) {
            assertChannel(session.methods, listener);
        }
        return session;
    };
    // The bearer's verified proof: the platform's identity assertion, its own session if the token parses as one, else a
    // Google ID token. A session from a passkey that has since been removed is refused: the session outlived the
    // credential behind it. So is one whose proof stands on another channel than this request's (listener.ts),
    // and one bound to a device whose key did not sign this request.
    const identify = async (bearer: string, presented: Presented): Promise<Proof> => {
        const assertion = await assertionProof(bearer);
        if (assertion !== undefined) {
            return assertion;
        }
        const session = await standingSession(bearer, presented.listener);
        if (session === undefined) {
            return { ...(await deps.verify(bearer)), methods: ["google"] };
        }
        if (session.key !== undefined) {
            if (deps.sessionProofs === undefined) {
                throw new Error("this session is bound to a device, and nothing here checks its proof");
            }
            deps.sessionProofs.check(session.key, bearer, presented);
        }
        return { ...session, renewal: true };
    };
    // Whether only the platform's word stands behind this proof: an assertion, or a session minted from one, with no
    // passkey or recovery code of this daemon's own added since. Those need the person's opt-in off a hosted machine.
    const vouchedOnly = (proof: Proof): boolean =>
        deps.assertionsForAnyone !== true &&
        proof.methods.includes("email") &&
        !proof.methods.includes("passkey") &&
        !proof.methods.includes("recovery");
    // The owner's half of the opt-in: an owner who bound with Google is never opened by the platform's word alone.
    const requireOwnerOptIn = async (proof: Proof): Promise<void> => {
        if (vouchedOnly(proof) && !((await deps.owner.emailSignIn?.()) ?? false)) {
            throw new ForbiddenError("the owner of this sandbox signs in here with Google or a passkey, not an email code", EMAIL_SIGN_IN_OFF);
        }
    };
    const enforce = async (proof: Proof, owner: string): Promise<ProvenCaller> => {
        if (sameEmail(proof.email, owner)) {
            await requireOwnerOptIn(proof);
            return { ...proof, tier: "owner" };
        }
        const member = (await deps.members.list()).find(({ email }) => sameEmail(email, proof.email));
        if (member === undefined) {
            throw new ForbiddenError("not authorized for this sandbox");
        }
        if (vouchedOnly(proof) && member.emailSignIn !== true) {
            throw new ForbiddenError("email sign-in is not on for you on this sandbox: ask its owner to allow it", EMAIL_SIGN_IN_OFF);
        }
        // The address as the claim carries it, whatever case the roster row was written in.
        return { ...memberCaller(member), ...proof };
    };
    // The require-passkey policy, read per request like the roster (proof-methods.ts says which proofs pass it).
    const requirePasskey = async (caller: ProvenCaller, enrolment: boolean): Promise<void> => {
        if (deps.passkeys === undefined || !(await deps.passkeys.required())) {
            return;
        }
        if (meetsPasskeyPolicy(caller.methods)) {
            return;
        }
        const enrolled = await deps.passkeys.enrolled(caller.email);
        if (enrolment && !enrolled) {
            return;
        }
        throw new PasskeyRequiredError(enrolled);
    };
    // The owner's proof from a bearer. The require-passkey policy is not asked here: retiring access and spending a
    // recovery code stay open to an owner it would otherwise hold out, and neither adds power the bearer did not have.
    const ownerProof = async (bearer: string, presented: Presented): Promise<Proof> => {
        if (bearer === "") {
            throw new Error("missing bearer token");
        }
        const proof = await identify(bearer, presented);
        const owner = await deps.owner.read();
        if (owner === undefined || !sameEmail(proof.email, owner)) {
            throw new ForbiddenError("not the sandbox owner");
        }
        await requireOwnerOptIn(proof);
        return proof;
    };
    // The platform's ticket as a proof, or undefined for every other bearer. A ticket-shaped bearer that fails to verify
    // is refused here, not handed to Google to fail more slowly.
    const ticketProof = (bearer: string): Proof | undefined => {
        if (!isOwnerTicket(bearer)) {
            return undefined;
        }
        const vouched = deps.ownerTicket?.(bearer);
        if (vouched === undefined) {
            throw new Error("owner ticket refused: not for this sandbox, expired, or not the platform's");
        }
        return { ...vouched, methods: ["ticket"] };
    };
    // First-bind takes only a fresh Google proof, the platform's ticket or its identity assertion; a lingering session
    // can't seed it. `platformHeld` is a proof from the platform on a machine the platform holds (a hosted one), which
    // satisfies the connect-token gate by itself; every other proof needs the token beside it. An owner who binds with an
    // assertion is recorded as signing in by email, the only way the platform can let them back in.
    const bind = async (bearer: string, firstBind: string | undefined, vouched: Proof | undefined, platformHeld: boolean): Promise<ProvenCaller> => {
        const proof: Proof = vouched ?? { ...(await deps.verify(bearer)), methods: ["google"] };
        if (!platformHeld && deps.connectToken !== undefined && (firstBind === undefined || !tokenEquals(firstBind, deps.connectToken))) {
            throw new Error("first-bind requires the connection token");
        }
        // Checked after the connect-token gate: a missing token is a setup problem (401), a wrong account is 403.
        if (deps.expectedOwner !== undefined && !sameEmail(proof.email, deps.expectedOwner)) {
            throw new ForbiddenError(`this sandbox is registered to ${deps.expectedOwner}`);
        }
        await deps.owner.write(proof.email, { emailSignIn: proof.methods.includes("email") });
        return { ...proof, tier: "owner" };
    };
    return {
        authorize: async (bearer, firstBind, options = {}) => {
            await requireBrowserAccess();
            if (bearer === "") {
                throw new Error("missing bearer token");
            }
            const owner = await deps.owner.read();
            const ticket = ticketProof(bearer);
            if (owner === undefined) {
                const assertion = ticket === undefined ? await assertionProof(bearer) : undefined;
                return bind(
                    bearer,
                    firstBind,
                    ticket ?? assertion,
                    ticket !== undefined || (assertion !== undefined && deps.assertionsForAnyone === true),
                );
            }
            const caller = await enforce(ticket ?? (await identify(bearer, options)), owner);
            await requirePasskey(caller, options.enrolment === true);
            return caller;
        },
        authorizeSession: async (bearer, listener) => {
            await requireBrowserAccess();
            const session = await standingSession(bearer, listener);
            const owner = await deps.owner.read();
            if (session === undefined || owner === undefined) {
                throw new Error("not a session of this sandbox's");
            }
            const caller = await enforce(session, owner);
            await requirePasskey(caller, false);
            return caller;
        },
        authorizeProven: async (proof) => {
            await requireBrowserAccess();
            const owner = await deps.owner.read();
            if (owner === undefined) {
                throw new Error("this sandbox has no owner yet");
            }
            const caller = await enforce(proof, owner);
            await requirePasskey(caller, false);
            return caller;
        },
        authorizeOwner: async (bearer, presented = {}) => {
            await requireBrowserAccess();
            await ownerProof(bearer, presented);
        },
        authorizeRetirement: async (bearer, presented = {}) => {
            await ownerProof(bearer, presented);
        },
        authorizeRecovery: async (bearer, presented = {}) => {
            await requireBrowserAccess();
            return { ...(await ownerProof(bearer, presented)), tier: "owner" };
        },
    };
};
