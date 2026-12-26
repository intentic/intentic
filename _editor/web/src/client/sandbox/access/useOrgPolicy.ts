import {
    ORG_SECTIONS,
    type OrgAsk,
    type OrgPolicy,
    type OrgPolicyState,
    type OrgSection,
    type OrgSectionMode,
    OrgSectionSchema,
    orgSectionMode,
} from "@intentic/sandbox-contract/schemas/organisation";
import { computed, type ComputedRef, effectScope } from "vue";
import { queryClient } from "../../../lib/queryPersistence";
import { useSandboxSession } from "../../session/sandboxSession";
import { rpcQuery } from "../rpcQuery";
import { sandboxRpc } from "../sandboxRpc";
import { supportsRoute } from "../useDaemonRoutes";
import { useSandboxQuery } from "../useSandboxQuery";

// The organisation policy the active sandbox's daemon enforces (GET /org/policy),
// read so the editor draws what the daemon will refuse: a hidden section leaves the index, a locked one is shown
// read-only, a terminal kept to the admins is not offered. Rendering only, never the boundary: the daemon refuses a locked
// change whatever this says. A personal sandbox, or a daemon too old to have the route, reads as unbound, which changes
// nothing. Too old is known from the hello's route list, so such a daemon is never asked (released daemons up to 1.337.0
// lack it, and each ask came back as an error naming the route).

const isOrgSection = (slug: string): slug is OrgSection => OrgSectionSchema.safeParse(slug).success;

// Hub sections that are no organisation section of their own, by the section whose lock holds them: the one the daemon
// files their writes under (sandbox-contract policy/org-locks.ts). The privacy shield, the judge's policy and every
// setting the three pages write (`settings.set`) are the Agent section's routes, which is where these three pages were
// until 2026-10-16; a lock that let them go when they moved would be one a reader could undo by finding them.
const HELD_WITH: ReadonlyMap<string, OrgSection> = new Map([
    [`privacy-shield`, `agent`],
    [`guardrails`, `agent`],
    [`retention`, `agent`],
    // The Roles page, whose organisation section keeps the id it had as Personas (organisation.ts ORG_SECTIONS).
    [`roles`, `personas`],
]);
/** The organisation section a hub page stands under; undefined for a page no organisation holds. */
export const orgSectionOf = (slug: string): OrgSection | undefined => HELD_WITH.get(slug) ?? (isOrgSection(slug) ? slug : undefined);

const read = rpcQuery(`org.policy`, undefined, { unpersisted: true });

interface OrgRead {
    readonly state: ComputedRef<OrgPolicyState | undefined>;
}
// One read for the page, made on first use in a scope of its own, since a menu built on a press asks it as well as a
// component (as useMembers.ts `selfRead`).
let shared: OrgRead | undefined;
const orgRead = (): OrgRead => {
    shared ??= effectScope(true).run((): OrgRead => {
        // Unpersisted: a lock read from yesterday's cache would draw a section open, or shut, that no longer is.
        const { query } = useSandboxQuery({ ...read, enabled: computed(() => supportsRoute(`org.policy`)) });
        return { state: computed(() => query.data.value) };
    });
    // SAFETY: `run` on a scope that is active answers what its callback returned, which is always a read here.
    return shared as OrgRead;
};

/** What the reader asked the organisation about one section, newest first, their agents' cards aside. */
const asksBy = (policy: OrgPolicy | undefined, section: OrgSection, email: string | undefined): readonly OrgAsk[] =>
    (policy?.asks ?? []).filter((ask) => ask.need === undefined && ask.section === section && ask.by.toLowerCase() === email?.toLowerCase());

export function useOrgPolicy() {
    const { state } = orgRead();
    const { presentedEmail } = useSandboxSession();
    const bound = computed(() => (state.value?.bound === true ? state.value : undefined));
    const policy = computed<OrgPolicy | undefined>(() => bound.value?.policy);
    // An admin of the organisation is refused nothing it holds here: what they change is theirs to change.
    const admin = computed(() => bound.value?.admin === true);
    /** How the organisation holds a hub page for everyone but its admins. */
    const heldFor = (slug: string): OrgSectionMode => {
        const section = orgSectionOf(slug);
        return section === undefined ? `open` : orgSectionMode(policy.value, section);
    };
    // A hub slug's mode for this reader; a slug no organisation holds (Overview, Usage, Activity, Audit, an extension's view) is always open.
    const modeOf = (slug: string): OrgSectionMode => (admin.value ? `open` : heldFor(slug));
    const hidden = computed<ReadonlySet<string>>(() => {
        const sections = ORG_SECTIONS.filter((section) => modeOf(section) === `hidden`);
        const held = [...HELD_WITH].filter(([, section]) => sections.includes(section)).map(([slug]) => slug);
        return new Set<string>([...sections, ...held]);
    });
    /** When a section an admin opened here for a while closes again (ISO); undefined for one that is not so. */
    const openUntil = (slug: string): string | undefined => {
        const section = orgSectionOf(slug);
        return modeOf(slug) === `open` && !admin.value ? policy.value?.allowed?.find((opened) => opened.section === section)?.until : undefined;
    };
    /** The reader's own latest ask for a section, while it waits or was turned down; one that was allowed has done its work. */
    const askOf = (section: OrgSection): OrgAsk | undefined => {
        const latest = asksBy(policy.value, section, presentedEmail.value)[0];
        return latest?.answer === undefined || latest.answer === `declined` ? latest : undefined;
    };
    return {
        policy,
        admin,
        /** Whether the organisation's admins run this sandbox; undefined for a personal one and where the daemon cannot say. */
        joined: computed(() => bound.value?.joined),
        /** Whether terminals here are for the organisation's admins and the reader is not one. */
        terminalsHeld: computed(() => policy.value?.terminal === `admins` && !admin.value),
        heldFor,
        modeOf,
        hidden,
        openUntil,
        askOf,
    };
}

// Each answers the policy as it then stands, the ask or the owner's word in it.
const adopt = (state: OrgPolicyState): void => void queryClient.setQueryData(read.queryKey.value, state);

/** Asks the organisation to open a section, in the reader's name. */
export const askOrg = async (section: OrgSection, why: string): Promise<void> =>
    adopt(await sandboxRpc.org.ask({ section, ...(why === `` ? {} : { why }) }));

/** The owner's word that the organisation's admins run this sandbox. */
export const letAdminsIn = async (orgId: string): Promise<void> => adopt(await sandboxRpc.org.join({ orgId }));
