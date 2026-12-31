import { docsPages } from "./docs";
import { referenceGroups, referenceHref } from "./reference";

// One product concept at its two depths: how to use it (its one docs page) and exactly what it calls (the API groups
// that do it). A docs page links its API groups under its title, and an API group page links back to the docs page
// that explains it. Most readers land on one deep page from search or the app and read only that page, so the page
// itself has to say where the other depth is.

/** A link to one of a topic's depths. */
export interface TopicLink {
    label: string;
    href: string;
}

export interface Topic {
    /** The docs page that teaches it: the topic's one home. */
    docs: string;
    /** The sandbox API groups that do it, by group name (the first path segment under /api/). Each group has one home. */
    api: string[];
}

export const topics: Topic[] = [
    { docs: "parallel-agents", api: ["agent", "agents", "sessions", "undertakings"] },
    { docs: "review", api: ["diff", "git", "history"] },
    { docs: "guardrails", api: ["guardrails", "safety", "approvals", "privacy"] },
    { docs: "automations", api: ["automations", "workflows", "loops", "services", "ci", "forge"] },
    { docs: "phone", api: ["push"] },
    { docs: "remote-runners", api: ["runners", "offload"] },
    {
        docs: "capabilities",
        api: ["capabilities", "needs", "secrets", "stackGrants", "accounts", "hub", "skills", "vpn", "netdisk", "exit"],
    },
    { docs: "your-machine", api: ["remote", "audio", "camera"] },
    { docs: "your-browser", api: ["browser", "bookmarks"] },
    { docs: "extension-kit", api: ["extensions"] },
    { docs: "models", api: ["providers", "usage", "endpoints", "translator"] },
    { docs: "access", api: ["accessProfiles", "share", "shareLinks", "seal"] },
    { docs: "data-protection", api: ["compliance", "audit"] },
    { docs: "move-sandbox", api: ["sandboxMoves", "sandboxBackups"] },
    { docs: "lost-computer", api: ["secondHost"] },
    { docs: "roles", api: ["roles"] },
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

/** An API group's label and address, for a link. */
export const apiGroupLink = (name: string): TopicLink => {
    const entry = referenceGroups.find(({ group }) => group.name === name);
    return { label: entry?.group.label ?? name, href: referenceHref(name) };
};
