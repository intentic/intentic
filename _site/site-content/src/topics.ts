import { docsPages } from "./docs";
import { productHref, productPages, WHERE_IT_RUNS_PATH } from "./product";
import { referenceGroups, referenceHref } from "./reference";

// One product concept at its three depths: why you'd want it (a feature page), how to use it (its one docs page), and
// exactly what it calls (the API groups that do it). A docs page draws the other two under its title, an API group
// page links back to the docs page that explains it, and a feature page ends on its docs page. Most readers land on
// one deep page from search or the app and read only that page, so the page itself has to say where the other
// depths are.

/** A link to one of a topic's depths. */
export interface TopicLink {
    label: string;
    href: string;
}

export interface Topic {
    /** The docs page that teaches it: the topic's one home. */
    docs: string;
    /** Why you'd want it, for the reader still deciding: a feature page or the Where it runs hub. */
    feature?: TopicLink;
    /** The sandbox API groups that do it, by group name (the first path segment under /api/). Each group has one home. */
    api: string[];
}

const feature = (slug: string): TopicLink => {
    const page = productPages.find((entry) => entry.slug === slug);
    if (page === undefined) {
        throw new Error(`topics.ts: no feature page "${slug}"`);
    }
    return { label: page.navLabel, href: productHref(page.slug) };
};

export const topics: Topic[] = [
    { docs: "quickstart", feature: { label: "Where it runs", href: WHERE_IT_RUNS_PATH }, api: [] },
    { docs: "parallel-agents", feature: feature("run"), api: ["agent", "agents", "sessions", "undertakings"] },
    { docs: "review", feature: feature("review"), api: ["diff", "git", "history"] },
    { docs: "guardrails", api: ["guardrails", "safety", "approvals", "privacy"] },
    { docs: "automations", feature: feature("automate"), api: ["automations", "workflows", "loops", "services", "ci", "forge"] },
    { docs: "phone", api: ["push"] },
    { docs: "remote-runners", api: ["runners", "offload"] },
    {
        docs: "capabilities",
        feature: feature("connect"),
        api: ["capabilities", "needs", "secrets", "stackGrants", "accounts", "hub", "skills", "vpn", "netdisk", "exit"],
    },
    { docs: "your-machine", api: ["remote", "audio", "camera"] },
    { docs: "your-browser", api: ["browser", "bookmarks"] },
    { docs: "extensions", api: ["extensions"] },
    { docs: "models", api: ["providers", "usage", "endpoints", "translator"] },
    { docs: "access", api: ["accessProfiles", "areas", "share", "shareLinks", "seal"] },
    { docs: "data-protection", api: ["compliance", "audit"] },
    { docs: "move-sandbox", api: ["sandboxMoves", "sandboxBackups"] },
    { docs: "big-picture", api: ["roles"] },
];

// A typo here would silently drop a link, so every name is checked against the trees at build.
const docsIds = new Set(docsPages.map((page) => page.id));
const groupNames = new Set(referenceGroups.map(({ group }) => group.name));
const homes = new Map<string, string>();
for (const topic of topics) {
    if (!docsIds.has(topic.docs)) {
        throw new Error(`topics.ts: no docs page "${topic.docs}"`);
    }
    for (const group of topic.api) {
        if (!groupNames.has(group)) {
            throw new Error(`topics.ts: no API group "${group}" (topic ${topic.docs})`);
        }
        const other = homes.get(group);
        if (other !== undefined) {
            throw new Error(`topics.ts: API group "${group}" has two homes, ${other} and ${topic.docs}`);
        }
        homes.set(group, topic.docs);
    }
}

/** The topic a docs page is the home of, if it is one. */
export const topicOfDocs = (docsId: string): Topic | undefined => topics.find((topic) => topic.docs === docsId);

/** The docs page that explains an API group, if any. */
export const docsOfApiGroup = (group: string): string | undefined => homes.get(group);

/** The docs page a feature page ends on. */
export const docsOfFeature = (href: string): string | undefined => topics.find((topic) => topic.feature?.href === href)?.docs;

/** An API group's label and address, for a link. */
export const apiGroupLink = (name: string): TopicLink => {
    const entry = referenceGroups.find(({ group }) => group.name === name);
    return { label: entry?.group.label ?? name, href: referenceHref(name) };
};
