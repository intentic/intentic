import { type CapabilityKind, CapabilityKindSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import type { IconName } from "@intentic/ui";

// The glyph a kind wears wherever nothing more particular is drawn: a tile with no logo or icon of its own, a map node
// whose tile is not loaded, a peer's Connect button. The bolt is reserved for unknown kinds.
export const KIND_ICONS = {
    mcp: `mcp`,
    cli: `terminal`,
    plugin: `th-large`,
    extension: `extensions`,
    ssh: `ssh`,
    vpn: `vpn`,
    exit: `geo-exit`,
    netdisk: `network-drive`,
    docker: `docker`,
    browser: `globe`,
    identity: `user`,
    device: `desktop`,
    webext: `browsers`,
    phone: `mobile`,
    agent: `robot`,
    endpoint: `sparkles`,
    localmodel: `cpu`,
    wallet: `wallet`,
    fleet: `boxes`,
} as const satisfies Record<CapabilityKind, IconName>;

// A kind's glyph, the bolt for a kind this build does not know (a newer daemon's).
export const kindIcon = (kind: string): IconName => {
    const known = CapabilityKindSchema.options.find((candidate) => candidate === kind);
    return known === undefined ? `bolt` : KIND_ICONS[known];
};
