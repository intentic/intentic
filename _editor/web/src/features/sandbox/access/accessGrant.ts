import { profileAccess } from "@intentic/sandbox-contract/schemas/access-profiles";
import {
    type AgentAccess,
    type CredentialReach,
    MANAGE_RIGHTS,
    type ManageRight,
    type Member,
    type MemberAccess,
    type MemberGrant,
    memberAccess,
    tierOf,
} from "@intentic/sandbox-contract/schemas/members";
import type { GrantedTier } from "@intentic/sandbox-contract/schemas/shared";
import { googleMailbox } from "../../../client/auth/signInMethods";
import { type AccessAnswers, type AccessProblem, accessProblem, drivesAgents } from "./answers/accessAnswers";

// One person's access as the People panel edits it, and the grant that writes it. Pure, since the panel, the roster's
// tiles and the Access page's two writes (daemon first, platform second) all read it.

// Whether they manage the sandbox, the answers of their own or the shared access they hold in place of them, the parts
// of the sandbox they run besides, and how they sign in. Each control in the panel changes one of these, and the whole of
// it is sent as one grant, so no half-made access ever reaches the daemon.
export interface AccessDraft extends AccessAnswers {
    readonly manage: boolean;
    readonly manages?: readonly ManageRight[] | undefined;
    readonly profile?: string | undefined;
    readonly emailSignIn: boolean;
}

/** Nothing to spend: what a new person starts with, so turning agents on later never hands over everything unasked. */
const noReach = (): CredentialReach => ({ capabilities: [], secrets: [] });

/**
 * A new person: sees the workspace, starts nothing, spends no connection or secret, signs in as an address of theirs
 * usually would. Runs on every AI account once agents are turned on: an empty list would make turning them on do
 * nothing, and which accounts pay for their turns is a narrowing the owner makes on purpose.
 */
export const newPerson = (email: string): AccessDraft => ({
    manage: false,
    agents: `off`,
    emailSignIn: emailSignInByDefault(email),
    credentials: noReach(),
});

/** What the daemon holds for a person, or the platform's tier alone for a row the daemon never wrote. */
export const draftOf = (row: Member | undefined, recorded: GrantedTier): AccessDraft => {
    const { manage, agents, see, edit, lands, manages } = memberAccess(row ?? { tier: recorded });
    return {
        manage,
        manages,
        profile: row?.profile,
        agents,
        areas: see === undefined ? undefined : [...see],
        edit: edit === `none` || manage ? undefined : edit === `all` ? edit : [...edit],
        lands,
        assistants: row?.assistants,
        credentials: row?.credentials,
        aiAccounts: row?.aiAccounts,
        tools: row?.tools,
        emailSignIn: row?.emailSignIn === true,
    };
};

/** What a draft comes to, as every floor and the one word on their tile read it. */
export const accessOf = (draft: AccessDraft): MemberAccess =>
    draft.manage ? memberAccess({ tier: `maintainer` }) : { ...profileAccess(draft), manages: draft.manages };

// What a person's conversations spend, as a grant sends it: always said, so the row holds what the panel shows.
const spendOf = ({ credentials, aiAccounts }: AccessDraft): Pick<MemberGrant, `credentials` | `aiAccounts`> => ({
    credentials: credentials ?? `all`,
    aiAccounts: aiAccounts ?? `all`,
});

/**
 * The parts of the sandbox a way of working can be given besides its own work: none to a person who only chats or works
 * through their home conversation (the contract refuses them), and AI accounts of their own only to someone whose agents
 * run, since an account nothing runs on is no answer.
 */
export const rightsOffered = (agents: AgentAccess): readonly ManageRight[] => {
    if (agents === `chat` || agents === `home`) {
        return [];
    }
    return drivesAgents(agents) ? MANAGE_RIGHTS : MANAGE_RIGHTS.filter((right) => right !== `ownAccounts`);
};

/** The rights a draft holds that its way of working can carry, in the contract's order; the rest are dropped with it. */
export const rightsFor = (agents: AgentAccess, manages: readonly ManageRight[] | undefined): ManageRight[] =>
    rightsOffered(agents).filter((right) => manages?.includes(right) === true);

// The daemon's `/members` body. The tier is the one the access makes; a maintainer carries only what its conversations
// may spend besides, since that tier is every other answer, every right included. A folder list's ABSENCE is the whole
// workspace, so it is omitted rather than sent empty. Everything else is always sent, no limit as `all`, so the row says
// what the panel decided instead of what a tier used to mean or what the row held before; rights ride beside a shared
// access too, since one never carries them.
export const draftGrant = (email: string, draft: AccessDraft): MemberGrant => {
    const { see, edit, agents, lands } = profileAccess(draft);
    const body: MemberGrant = { email, tier: tierOf(accessOf(draft)), emailSignIn: draft.emailSignIn };
    if (draft.manage) {
        return { ...body, ...spendOf(draft) };
    }
    body.manages = rightsFor(agents, draft.manages);
    if (draft.profile !== undefined) {
        body.profile = draft.profile;
        return body;
    }
    body.agents = agents;
    if (see !== undefined) {
        body.areas = [...see];
    }
    if (edit !== `none`) {
        body.edit = edit === `all` ? edit : [...edit];
    }
    // Only a home-only person's home lands by itself, and only when said: silence takes it back.
    if (lands === true) {
        body.lands = true;
    }
    // Whom a chat may talk to, or the role an assistant wears: silence would keep the ones the row holds.
    if (agents === `home` || agents === `chat`) {
        body.assistants = draft.assistants ?? `all`;
    }
    return { ...body, tools: draft.tools ?? `all`, ...spendOf(draft) };
};

/** Why the panel holds a draft back instead of saving it. Full access is every answer but what its agents run on. */
export const draftProblem = (draft: AccessDraft, reaches: number | undefined): AccessProblem | undefined =>
    accessProblem(draft.manage ? { aiAccounts: draft.aiAccounts } : draft, reaches);

// Whether an invite lets its address sign in with an email code by default: yes, except for an address Google itself
// holds, whose owner has Google's sign-in and needs no second road the owner did not ask for.
export const emailSignInByDefault = (email: string): boolean => !googleMailbox(email);
