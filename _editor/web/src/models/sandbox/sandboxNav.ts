import type { AccessWant, ManageRight } from "@intentic/sandbox-contract/schemas/members";
import type { IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { here, page, type PageLink, toInside } from "../../lib/routes/links";
import { settingHash } from "../../workbench/hub/hubSearch";

// The sandbox hub's index, as a table rather than markup: the hub draws these rows with their live badges, and the
// command palette turns the same rows into "Sandbox: …" destinations. One source, so a section added here cannot be
// reachable by click but not by name.

export interface SandboxSection {
    /** The `:tab` route param this section lives under (the sandbox's settings page, `settings/<slug>`). */
    readonly slug: string;
    readonly label: string;
    /** The name at the head of a phone's screen, for a page whose own is cut off there; absent, the label. */
    readonly short?: string;
    readonly icon: IconName;
    /** Withheld below maintainer, where the daemon refuses what the section is for. */
    readonly maintainer?: boolean;
    /**
     * The part of the sandbox the section runs (sandbox-contract members.ts `ManageRightSchema`): a person below
     * maintainer who was given it opens the section too, as the daemon opens its routes to them.
     */
    readonly right?: ManageRight;
    /**
     * The `publisher.name` id of a first-party extension whose `sandbox` view under this same slug the section draws as one
     * of its own parts, rather than as a row of its own. Only that extension's view is taken: a stranger's view under the
     * name would read as the sandbox's own record. Below maintainer, a section that is only that view leaves the index
     * while no view fills it.
     */
    readonly embeds?: string;
    /** A daemon route the section is drawn from: a daemon that does not serve it leaves the section out of the index. */
    readonly route?: string;
    /** Read across rather than down, as a drawing is: the page is given the wide column (<SplitView>'s `wide`). */
    readonly wide?: boolean;
    /**
     * Pages opened from inside this one, for a task somebody comes for now and then: an address and a place in the search
     * and the palette, no row in the index. The section draws the door, and the hub the way back. Each has its own gating;
     * where a reader may open the page and not the section, the page stands in the index in its place.
     */
    readonly pages?: readonly SandboxSection[];
}

/**
 * One row for several sections, drawn as tabs above whichever of them is open (workbench/hub/HubLayout.vue). It is the
 * door for pages few readers open, which as rows of their own made the index long for everyone who never does. Each
 * part keeps its own address, gating and organisation lock; the row opens the first part this reader may open, and
 * leaves the index when there is none.
 */
export interface SandboxTabbedRow {
    /** The row's own key, never a route: each of its parts is one. */
    readonly key: string;
    readonly label: string;
    readonly icon: IconName;
    readonly parts: readonly SandboxSection[];
}

export type SandboxNavRow = SandboxSection | SandboxTabbedRow;

export const isTabbedRow = (row: SandboxNavRow): row is SandboxTabbedRow => `parts` in row;

export interface SandboxSectionGroup {
    readonly key: string;
    readonly label: string;
    readonly items: readonly SandboxNavRow[];
}

/** The section a param-less `/sandbox` shows; its row writes no param, so no section has two URLs. */
export const SANDBOX_DEFAULT_SECTION = `overview`;

// No live-status row or badge; Extensions' update count is the only thing here anyone looks for.
export const sandboxSectionGroups = (): readonly SandboxSectionGroup[] => [
    {
        key: `box`,
        label: t(`sandbox.sandboxNav.box`),
        items: [{ slug: `overview`, label: t(`sandbox.sandboxNav.overview`), icon: `info-circle` }],
    },
    {
        key: `configuration`,
        label: t(`sandbox.sandboxNav.configuration`),
        items: [
            // What the agent runs on, before how it behaves: every account, subscription, local model and endpoint this
            // box can reach, and the one place a first one is connected. Maintainer, as the daemon holds every sign-in.
            // Above Environment and Secrets: most owners connect a model first; the box plumbing can wait.
            // Someone given AI accounts of their own connects theirs here, and renames or disconnects only those.
            { slug: `models`, label: t(`shared.models`), icon: `sparkles`, maintainer: true, right: `ownAccounts` },
            { slug: `agent`, label: t(`shared.agent`), icon: `robot`, maintainer: true },
            {
                slug: `environment`,
                label: t(`sandbox.words.environment`),
                icon: `box`,
                // Bringing things here from another of the reader's sandboxes, or from a file: a task and not a setting, so
                // its door is a row under what the sandbox has (parts/copies/CopyDoor.vue). For its first hours (2026-12-27) it was
                // a row under Overview, the second thing anyone read here. No `route`: on a sandbox from before it the page
                // says so with the way to update, where a missing one would leave its doors opening nothing.
                pages: [{ slug: `copy`, label: t(`sandbox.copy.title`), short: t(`sandbox.sandboxNav.copy`), icon: `copy`, maintainer: true }],
            },
            { slug: `secrets`, label: t(`sandbox.sandboxNav.secrets`), icon: `key`, maintainer: true, right: `secrets` },
            // Finding, installing, managing and disabling as one.
            { slug: `extensions`, label: t(`sandbox.sandboxNav.extensions`), icon: `extensions` },
        ],
    },
    {
        key: `reach`,
        label: t(`sandbox.sandboxNav.reach`),
        items: [
            // Who may use this box: members, invites, roles. `shield`, not a person (Roles is a card, one row below).
            // Access stays below maintainer: revoking your own grant is anyone's. Areas, what the folders behind a grant
            // are, was the row below until 2026-10-26; it is a part of Access now, beside the profiles built from it.
            { slug: `access`, label: t(`sandbox.words.access`), icon: `shield` },
            // Who this box acts as outward; not beside `agent` in Configuration, easy to conflate, opposite in stakes.
            // Devices was the last row here until 2026-10-01; it is a rail view of its own now (/devices).
            { slug: `roles`, label: t(`shared.roles`), icon: `id-card`, maintainer: true },
            // This sandbox's identity and whom it blocked; the conversations are the rail's Messages page.
            { slug: `messages`, label: t(`sandbox.sandboxNav.messages`), icon: `envelope`, maintainer: true, route: `messages.threads` },
            // The whole of the group on one drawing: who gets in, the box, and everything it reaches, each line drawn from
            // what the daemon enforces. Last, not first: it sets nothing, and every line on it is changed on one of the
            // rows above (or Models, Secrets, Devices), which its caption links to. It was the group's first row until
            // 2026-10-17, which put a read-only picture ahead of the pages people come to change. A row of its own, not a
            // tab on Access: it draws areas, roles, secrets and everything the box reaches, which Access does not own,
            // and Access is a guest's one section while the map is a maintainer's. Maintainer, as most of what it draws
            // is a maintainer's read (connections, tokens, links).
            { slug: `map`, label: t(`sandbox.sandboxNav.map`), icon: `sitemap`, maintainer: true, wide: true },
        ],
    },
    {
        // How this box handles what passes through it, and what happened in it: two rows, one for what is set and one for
        // what is read. Few readers open either, so each is a single door with its pages as tabs inside, and every page is
        // still a destination by name in the palette. Until 2026-10-17 they were two groups of six rows (Privacy & safety,
        // then Records), which made the index long for everyone who never opens them; before 2026-10-16 this group was
        // Oversight's three rows; until 2026-12-20 the second was Activity alone, and Usage a row of the box's.
        key: `oversight`,
        label: t(`sandbox.sandboxNav.oversight`),
        items: [
            {
                // How this box handles what passes through it, as the pages that set it: what a data protection officer
                // reads first, then what may leave the box and in what form, what the agent may do without asking a
                // person, and how long each record is kept and where a copy of the audit trail goes. Each was a part of
                // another page until 2026-10-16 (the shield and the judge were Agent ▸ Safety, retention Agent ▸ Finishing
                // and Audit log ▸ How it is kept), so Data protection's measures led out into pages named for something
                // else. A setting about one thing stays with that thing: a secret's gate on Secrets, a member's role on
                // Access, an area on Areas; Data protection links to them as it links to these.
                // Maintainer, as the daemon refuses their reads and writes below; an organisation's Agent lock holds the
                // three that write settings (client/sandbox/access/useOrgPolicy.ts), since the daemon files their routes under it.
                key: `privacy`,
                label: t(`sandbox.sandboxNav.privacy`),
                icon: `lock`,
                parts: [
                    { slug: `data-protection`, label: t(`sandbox.sandboxNav.dataProtection`), icon: `lock`, maintainer: true },
                    { slug: `privacy-shield`, label: t(`sandbox.sandboxNav.privacyShield`), icon: `eye-slash`, maintainer: true, right: `privacy` },
                    { slug: `guardrails`, label: t(`sandbox.sandboxNav.guardrails`), icon: `approvals`, maintainer: true },
                    // Keeping, every period (the finished agents' Agent ▸ Finishing's until 2026-12-20), at its old slug.
                    { slug: `retention`, label: t(`sandbox.sandboxNav.retention`), icon: `history`, maintainer: true },
                ],
            },
            {
                // What happened, read and never set: what the agents did (Activity, whose turns are the Activity
                // extension's view; core, since an extension can be switched off), what people did (the audit log, its
                // last part from 2026-10-17 to 2026-12-20) and what it all used. A member opens Activity alone, its turns
                // narrowed to the conversations they may see; the daemon refuses them the other two.
                key: `records`,
                label: t(`sandbox.sandboxNav.records`),
                icon: `wave-pulse`,
                parts: [
                    { slug: `activity`, label: t(`sandbox.sandboxNav.activity`), icon: `wave-pulse`, embeds: `intentic.activity` },
                    { slug: `audit`, label: t(`sandbox.sandboxNav.audit`), icon: `list-check`, maintainer: true },
                    { slug: `usage`, label: t(`sandbox.sandboxNav.usage`), icon: `usage`, maintainer: true },
                ],
            },
        ],
    },
    // Recently deleted was a last `account` group here until 2026-10-07; it is the foot of the Devices board now
    // (devices/deleted), since nothing in it is about the sandbox this hub is named for.
];

// Functions, not constants, here and below: the rows carry words, and at import time no catalog is registered to read
// them from.
// A tabbed row's parts and a section's pages are sections like any other here: addresses, palette destinations, names no
// extension may take.
const builtInSections = (): readonly SandboxSection[] =>
    sandboxSectionGroups()
        .flatMap((group) => group.items)
        .flatMap((row) => (isTabbedRow(row) ? row.parts : [row, ...(row.pages ?? [])]));

/** The row each section with none of its own is found under, by slug: a tabbed row's parts, a section's pages. */
export const sandboxRowLabels = (): ReadonlyMap<string, string> =>
    new Map(
        sandboxSectionGroups()
            .flatMap((group) => group.items)
            .flatMap((row) => (isTabbedRow(row) ? row.parts : (row.pages ?? [])).map((section) => [section.slug, row.label] as const)),
    );

// Every built-in slug, derived from the rows themselves so adding a section cannot forget to guard its name. The hub also
// asks it which sections an organisation's lock may wrap (organisations/OrgHeldSection.vue).
export const sandboxBuiltInSlugs = (): ReadonlySet<string> => new Set(builtInSections().map((section) => section.slug));

/** One built-in section by its slug, a tabbed row's part included. */
export const sandboxSectionOf = (slug: string): SandboxSection | undefined => builtInSections().find((section) => section.slug === slug);

/** The extension whose view a section draws as one of its parts, if it draws one. */
export const sandboxEmbedOf = (slug: string): string | undefined => builtInSections().find((section) => section.slug === slug)?.embeds;

/**
 * Whether an extension's `sandbox` view may sit on the hub as a row of its own under this key: never a built-in's name,
 * and never for a guest, whose fence (lib/routes/guestPaths.ts) sends it back from there. A section that embeds one
 * extension's view under its own name takes it through `sandboxEmbedOf`, not as a row. Asked by the hub and by the
 * palette, so neither offers a row that opens something else.
 */
export const sandboxKeyAllowed = (key: string, guest: boolean): boolean => !guest && !sandboxBuiltInSlugs().has(key);

/** The one section a guest member has business in: their own card and their own passkeys (Access ▸ People, Sign-in). */
export const GUEST_SECTION = `access`;

/** Whether a reader who is not a guest opens this section: a maintainer every one, anyone else what is not held for one, or what they were given. */
export const sectionOpens = (section: SandboxSection, canShip: boolean, holds: (right: ManageRight) => boolean): boolean =>
    canShip || section.maintainer !== true || (section.right !== undefined && holds(section.right));

/**
 * The built-in sections this reader can actually open; anything else would land on a row the hub redirects away from. A
 * guest sees one row, since the daemon refuses it every other section's reads. `holds` names the parts of the sandbox a
 * reader below maintainer was given.
 */
export const sandboxSections = (
    canShip: boolean,
    guest = false,
    orgHidden: ReadonlySet<string> = new Set(),
    holds: (right: ManageRight) => boolean = () => false,
): readonly SandboxSection[] =>
    builtInSections()
        .filter((section) => (guest ? section.slug === GUEST_SECTION : sectionOpens(section, canShip, holds)))
        // What the sandbox's organisation hides (client/sandbox/access/useOrgPolicy.ts) is no destination either.
        .filter((section) => !orgHidden.has(section.slug));

/** A section's link, the default named outright. */
export const sandboxSectionLink = (slug: string): PageLink => page.sandboxSettings(slug);

/** A section's address where the reader is (lib/routes/links.ts `here`); the default one names no section. */
export const sandboxSectionPath = (slug: string): string =>
    slug === SANDBOX_DEFAULT_SECTION ? here(page.sandboxSettings()) : here(sandboxSectionLink(slug));

/**
 * Where a door marked "sandbox" leads for this reader. The hub's own default is a section a guest is refused, and the
 * shell fence (lib/routes/guestPaths.ts) sends it home from the hub root before the hub can redirect — so a guest's door
 * names its one section outright rather than opening on a bounce.
 */
export const sandboxHubPath = (guest: boolean): string => sandboxSectionPath(guest ? GUEST_SECTION : SANDBOX_DEFAULT_SECTION);

/**
 * Access's parts (features/sandbox/access/SandboxAccess.vue), drawn as tabs and kept in the query as Agent's and
 * Activity's are; the first writes no param. Who may come in and what they are told, the bots work runs as when nobody
 * signs in, the shared access people, bots and roles can hold, how people prove who they are, what reaches the box with
 * nobody signing in, and what conversations were allowed past their role or folders. One page of ten groups until
 * 2026-10-19, which read as one long list of everything that has to do with getting in. Profiles and Areas were parts
 * until 2026-12-19: a profile is shared access now, and an area is the folders field inside an access, so the two
 * nouns a reader learns here are access and the role. Bots were a group of Programs then.
 */
export const ACCESS_PARTS = [`people`, `bots`, `shared`, `sign-in`, `programs`, `allowed`] as const;
export type AccessPart = (typeof ACCESS_PARTS)[number];

/** Addresses of parts that are gone, and the part each now opens: a bookmark, a search answer or a daemon's link from before. */
export const FORMER_ACCESS_PARTS: Readonly<Record<string, AccessPart>> = { profiles: `shared`, areas: `shared` };

/** The parts drawn below maintainer: the reader's own card, the people here now, and their own passkeys. */
export const MEMBER_ACCESS_PARTS: readonly AccessPart[] = [`people`, `sign-in`];

/** The parts drawn below maintainer for someone given People & access: who has access, and the shared access it is built from. */
export const PEOPLE_ACCESS_PARTS: readonly AccessPart[] = [`people`, `shared`, `sign-in`];

/** The Messages page (features/messages/), with the conversation with one contact open, by the contact's id here. */
export const messagesPath = (contact?: string): string => here(page.messages(contact));

/** The Messages page on the named sandbox, inside it: where a task handed to it as a contact waits for its owner's Allow. */
export const contactsHrefIn = (sandboxId: string): string => toInside(sandboxId, page.messages());

/** One part of Access by address; People, the first, writes no param. */
export const accessPath = (part: AccessPart = `people`): string =>
    here(page.sandboxSettings(`access`, { query: { section: part === `people` ? undefined : part } }));

/**
 * The cards of a person's panel that answer an access request where only Advanced draws them, by what was asked for:
 * editing by hand (a writer's tier) and AI accounts. An address naming one opens the Access page Advanced for the visit.
 */
const ACCESS_WANT_CARDS = new Map<AccessWant, string>([
    [`writer`, `access-person-edit`],
    [`aiAccounts`, `access-person-ai-accounts`],
]);
export const ACCESS_ADVANCED_CARDS = [...ACCESS_WANT_CARDS.values()];

/** The hash that lands an access request's review on the card answering it, or none where Simple draws that card. */
export const accessWantHash = (want: AccessWant): string => {
    const card = ACCESS_WANT_CARDS.get(want);
    return card === undefined ? `` : settingHash(card);
};

/** A person's panel on Access ▸ People, opened to review what they asked for. */
export const accessReviewPath = (email: string, want: AccessWant): string =>
    here(page.sandboxSettings(`access`, { query: { open: email }, hash: accessWantHash(want) }));

// Where Access ▸ Programs held Linked sandboxes until 2026-12-19, as a task waiting for its owner's yes linked to it: the
// Access page sends a reader who comes by it on to Messages, where Older sandboxes answer that task now.
export const LINKED_SANDBOXES_ANCHOR = `linked-sandboxes`;
