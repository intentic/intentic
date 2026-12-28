import type { InboxFacet } from "@intentic/extension-api";
import type { IconName } from "@intentic/ui";

// Each facet's glyph, on its rail row and on every row filed under it: who reported it, at a glance.
export const FACET_ICONS: Readonly<Record<InboxFacet, IconName>> = {
    users: `user`,
    forge: `pull-request`,
    ci: `bolt`,
    posthog: `usage`,
    sandboxes: `box`,
    operations: `server`,
};
