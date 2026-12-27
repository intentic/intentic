import type { NeedKind } from "../schemas/needs.js";
import { ORG_SECTIONS, orgAdministers, type OrgPolicy, type OrgSection, orgSectionMode } from "../schemas/organisation.js";
import type { CopyItemKind } from "../schemas/sandbox-copies.js";

// WHICH DAEMON ROUTES AN ORGANISATION'S LOCK COVERS, and the refusal the daemon's middleware hands a request to one of
// them. Named route by route rather than by contract group: a group mixes the
// changes a lock is about with operations it is not (a probe, a reveal, a sign-in being cancelled, a person confirming
// their own AI-literacy notice), and a lock that broke those would be a lock nobody could live with. A route added
// later is therefore open until it is listed here, which is the failure a reviewer can see in this file's diff.
//
// Names are the contract's own: `group.procedure` for a typed route, `METHOD /path` for a raw one (RAW_ROUTES). The
// test beside this checks every name against the route tables, so a rename cannot leave a lock pointing at nothing.

interface SectionRoutes {
    // Refused while the section is locked or hidden: every change the section's page makes.
    readonly changes: readonly string[];
    // Refused only while it is hidden: reads that put a value in front of a person, which hiding is meant to stop.
    readonly reveals?: readonly string[];
}

export const ORG_SECTION_ROUTES = {
    models: {
        changes: [
            "accounts.start",
            "accounts.complete",
            "accounts.rename",
            "accounts.disconnect",
            // The other subscriptions' sign-ins, and the keys read off a computer, are AI accounts as much as Claude's.
            "translator.connect",
            "translator.complete",
            "translator.disconnect",
            "arrivals.applyKeys",
        ],
    },
    agent: {
        // `privacy.learn` stays open: teaching the shield more values only ever adds protection.
        changes: [
            "settings.set",
            "settings.patch",
            "settings.setAgentDomain",
            // Commands a repository declares, run at the end of every turn.
            "settings.adoptRepoChecks",
            "privacy.setPolicy",
            "privacy.applyProposal",
            "privacy.forget",
            "safety.setPolicy",
            // What the agent stops for (guardrails.contract.ts): an organisation that holds the agent's settings holds it.
            "guardrails.setPosture",
            "guardrails.setPaymentCap",
            "guardrails.setPaymentConversationCap",
            "guardrails.setUseCase",
            "guardrails.clearUseCase",
            "guardrails.setItem",
            "guardrails.clearItem",
            "skills.save",
            "skills.switch",
            "skills.remove",
        ],
        reveals: ["privacy.reveal"],
    },
    // Rejecting a proposed tool and timing a rebuild stay open: neither changes what the sandbox is made of.
    environment: {
        changes: [
            "environment.approve",
            // An Install press in the Apps view approves the environment change itself (native-apps).
            "nativeApps.install",
            "nativeApps.installFile",
            "nativeApps.remove",
            "environment.decideRuntimeInstall",
            "environment.remove",
            "engines.setChannel",
            "engines.update",
            "engines.updateAll",
            "engines.revert",
        ],
    },
    // Secrets and connections share the Secrets page. Asking a named person to release one (`secrets.request`) stays
    // open: it changes nothing until that person says yes.
    secrets: {
        changes: [
            "secrets.set",
            "secrets.generate",
            "secrets.importValue",
            "secrets.regenerate",
            "secrets.remove",
            "secrets.setGate",
            "secrets.removeGate",
            "secrets.setHosts",
            "secrets.setPrograms",
            "secrets.setPolicy",
            "capabilities.add",
            "capabilities.remove",
            "capabilities.rename",
            "capabilities.setSecret",
            "capabilities.sshKey",
            "capabilities.certificateRequest",
            "capabilities.login",
            "capabilities.mcpSignIn",
            "capabilities.deviceSignIn",
        ],
        reveals: ["secrets.reveal"],
    },
    "data-protection": { changes: ["compliance.applyPreset"] },
    extensions: {
        changes: [
            "extensions.create",
            "extensions.remove",
            "extensions.setSettings",
            "extensions.approve",
            "extensions.setEnabled",
            "extensions.applyUpdate",
            "extensions.revert",
            "extensions.setUpdatePolicy",
            "extensions.setUpdateDefaults",
            "extensions.devSet",
            "extensions.devClear",
            "extensions.devReload",
        ],
    },
    // Leaving (`members.leave`) stays open: nobody can be held in a sandbox by a policy. Profiles and services
    // decide what people and unattended work may reach, so they are Access's too.
    access: {
        changes: [
            "members.grant",
            "members.revoke",
            "accessProfiles.save",
            "accessProfiles.hold",
            "accessProfiles.remove",
            "services.save",
            "services.remove",
            "seal.setHouse",
            // A token is a way in that outlives whoever minted it. Revoking one stays open: it only ever closes a door.
            "controlTokens.mint",
        ],
    },
    // Which folders may be handed out (2026-12-27: until then, the named areas that held them). No route of its own: a
    // folder is named in an access, so the daemon refuses the access that names one nobody here holds yet
    // (sandbox daemon access/refuse-access.ts).
    areas: { changes: [] },
    // The Roles section, under the id it had as Personas (organisation.ts ORG_SECTIONS).
    personas: { changes: ["roles.save", "roles.remove", "roles.savePrompt", "roles.saveSkill", "roles.removeSkill"] },
    updates: { changes: ["system.autoUpdate", "system.skipUpdate"] },
} as const satisfies Readonly<Record<OrgSection, SectionRoutes>>;

// Refused on ANY bound sandbox, whatever its sections say: acts by which the sandbox's owner would take the organisation's
// sandbox away from everyone else in it. Closing the daemon to every browser (what deleting one's account does to each
// owned sandbox) would leave a department's work unreachable by the colleagues who carry it on; the organisation
// releases the sandbox first if that is what it wants. Listed under `access`, the part of the sandbox it belongs to.
export const ORG_BOUND_ROUTES: readonly string[] = ["POST /system/access/disable"];

// Route name → the section it belongs to and whether it is a change or a reveal; built once.
type Covered = { readonly section: OrgSection; readonly kind: "change" | "reveal" | "bound" };
const COVERED: ReadonlyMap<string, Covered> = (() => {
    const covered = new Map<string, Covered>();
    for (const section of ORG_SECTIONS) {
        const routes: SectionRoutes = ORG_SECTION_ROUTES[section];
        for (const name of routes.changes) {
            covered.set(name, { section, kind: "change" });
        }
        for (const name of routes.reveals ?? []) {
            covered.set(name, { section, kind: "reveal" });
        }
    }
    for (const name of ORG_BOUND_ROUTES) {
        covered.set(name, { section: "access", kind: "bound" });
    }
    return covered;
})();

// The section a route belongs to, or undefined for one no lock covers.
export const orgSectionOfRoute = (routeName: string): OrgSection | undefined => COVERED.get(routeName)?.section;

export interface OrgLockRefusal {
    readonly error: string;
    readonly reason: "org-locked";
    readonly section: OrgSection;
    readonly org: string;
}

// The refusal for one request, or undefined to let it through. No policy (a personal sandbox) is always undefined:
// this function is the whole of what an organisation changes about a request, and for a personal sandbox it is nothing.
// `email` is the signed-in person's: an admin of the organisation changes what it holds as themselves, never through a
// program, which carries nobody's address.
export const orgLockRefusal = (policy: OrgPolicy | undefined, routeName: string | undefined, email?: string): OrgLockRefusal | undefined => {
    if (policy === undefined || routeName === undefined) {
        return undefined;
    }
    const covered = COVERED.get(routeName);
    if (covered === undefined) {
        return undefined;
    }
    if (covered.kind !== "bound" && orgAdministers(policy, email)) {
        return undefined;
    }
    const mode = orgSectionMode(policy, covered.section);
    const refused = covered.kind === "bound" || (covered.kind === "change" ? mode !== "open" : mode === "hidden");
    return refused ? lockedBy(policy, covered.section) : undefined;
};

const lockedBy = (policy: OrgPolicy, section: OrgSection): OrgLockRefusal => ({
    error: `${policy.orgName} manages this part of the sandbox (${section}); ask your organisation's admin to change it`,
    reason: "org-locked",
    section,
    org: policy.orgName,
});

// A terminal refused because the organisation keeps them to its admins (schemas/organisation.ts `terminal`).
export const orgTerminalRefusal = (policy: OrgPolicy | undefined, email: string | undefined): string | undefined =>
    policy?.terminal === "admins" && !orgAdministers(policy, email) ? `${policy.orgName} keeps terminals in this sandbox to its admins` : undefined;

// The refusal for a change the daemon makes itself rather than on a request, which no route lock sees: an agent's card
// being approved, or the guardrails' yes that needs no card.
export const orgSectionRefusal = (policy: OrgPolicy | undefined, section: OrgSection): OrgLockRefusal | undefined =>
    policy !== undefined && orgSectionMode(policy, section) !== "open" ? lockedBy(policy, section) : undefined;

// The needs whose yes is itself a change to a section. Every other kind is met by a route of its own (a connection's
// form) or changes nothing an organisation holds. A secret's value has no route in ORG_SECTION_ROUTES for that reason:
// the card itself waits for the organisation's admins (sandbox daemon needs/org-asks.ts).
export const ORG_NEED_SECTIONS: Readonly<Partial<Record<NeedKind, OrgSection>>> = { environment: "environment", secret: "secrets" };

export const orgNeedRefusal = (policy: OrgPolicy | undefined, kind: NeedKind): OrgLockRefusal | undefined => {
    const section = ORG_NEED_SECTIONS[kind];
    return section === undefined ? undefined : orgSectionRefusal(policy, section);
};

// What copying an item from another sandbox changes here, by its kind (schemas/sandbox-copies.ts). A kind not named is
// content (files, repositories, conversations), which no section holds. Copying is one route for every kind, so it is
// held here item by item rather than in ORG_SECTION_ROUTES, and the organisation's admins pass as they do there.
export const ORG_COPY_SECTIONS: Readonly<Partial<Record<CopyItemKind, OrgSection>>> = {
    app: "environment",
    environment: "environment",
    "ai-account": "models",
    connection: "secrets",
    secret: "secrets",
    instructions: "agent",
    settings: "agent",
    skill: "agent",
    role: "personas",
    extension: "extensions",
};

export const orgCopyRefusal = (policy: OrgPolicy | undefined, kind: CopyItemKind, email: string | undefined): OrgLockRefusal | undefined => {
    const section = ORG_COPY_SECTIONS[kind];
    return section === undefined || orgAdministers(policy, email) ? undefined : orgSectionRefusal(policy, section);
};

// A write refused because it would undo an organisation's pinned settings (schemas/organisation.ts `preset`): the
// preset items it would have loosened, by the ids the data protection page shows them under.
export interface OrgPinRefusal {
    readonly error: string;
    readonly reason: "org-pinned";
    readonly items: readonly string[];
    readonly org: string;
}

export const orgPinRefusal = (policy: Pick<OrgPolicy, "orgName">, items: readonly string[]): OrgPinRefusal => ({
    error: `${policy.orgName} requires ${items.join(", ")} to stay as it set them; ask your organisation's admin to change it`,
    reason: "org-pinned",
    items,
    org: policy.orgName,
});

// A grant refused because the organisation keeps its sandboxes to its own members (schemas/organisation.ts
// `membersOnly`).
export interface OrgMembersOnlyRefusal {
    readonly error: string;
    readonly reason: "org-members-only";
    readonly org: string;
}

export const orgMembersOnlyRefusal = (policy: Pick<OrgPolicy, "orgName">): OrgMembersOnlyRefusal => ({
    error: `${policy.orgName} gives access to its sandboxes only to its own members; ask your organisation's admin to add this person first`,
    reason: "org-members-only",
    org: policy.orgName,
});
