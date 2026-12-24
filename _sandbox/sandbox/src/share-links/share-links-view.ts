import type { ShareStatus } from "@intentic/api-contract/ingress";
import { shareLinkUrl } from "@intentic/sandbox-contract/crypto";
import type { ShareLink, ShareLinkState } from "@intentic/sandbox-contract/schemas/share-link";
import { opt } from "../opt.js";
import { secretOf } from "./share-links-keys.js";
import type { StoredLink } from "./share-links-store.js";

// A record as it is answered: never a key, only the link that carries one (`url`), which the sandbox's people see.
export const shareLinkOf = (link: StoredLink): ShareLink => ({
    id: link.id,
    title: link.title,
    source: link.source,
    ...opt("keptBy", link.keptBy),
    access: link.access,
    url: shareLinkUrl(link.origin, link.id, secretOf(link)),
    state: link.state,
    ...opt("error", link.error),
    createdAt: link.createdAt,
    updatedAt: link.updatedAt,
    expiresAt: link.expiresAt,
    notify: link.notify,
    bytes: link.bytes,
    files: link.manifest?.files.length ?? 0,
    views: link.views,
    lastViewedAt: link.lastViewedAt,
    viewers: link.viewers,
});

// The state a link is listed in: its keeper's, unless the last upload here failed and the keeper has not since taken
// the link down.
const stateOf = (link: StoredLink, status: ShareStatus): ShareLinkState => {
    if (status.state === "expired" || status.state === "removed" || status.state === "held") {
        return status.state;
    }
    if (link.state === "failed") {
        return "failed";
    }
    return status.state === "draft" ? "pending" : "live";
};

// Finish a commit from its response or the next status read, whichever reaches us first.
const confirmed = (link: StoredLink, version: number): StoredLink => {
    if (link.pending?.version !== version) {
        return link;
    }
    const { pending, masterKey: _oldKey, error: _cleared, ...kept } = link;
    return { ...kept, ...pending, state: "live" };
};

export const withStatus = (current: StoredLink, status: ShareStatus): StoredLink => {
    if (status.version < current.version) {
        return current;
    }
    const link = confirmed(current, status.version);
    return {
        ...link,
        state: stateOf(link, status),
        bytes: status.bytes,
        views: status.views,
        lastViewedAt: status.lastViewedAt,
        viewers: status.viewers.map((viewer) => ({ email: viewer.email, views: viewer.views, lastAt: viewer.lastAt })),
    };
};
