import type { CopyItem, CopyItemKind } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import type { IconName } from "@intentic/ui";
import { formatBytes, formatDayMonth } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { arrivesSignedOut, type CopyGroupId, staysBehind } from "../../../models/copies/copyPlan";

// The words the copy page says about a group and about one thing in it, and the glyph a thing without a mark of its own
// wears. Functions, since at import time no catalog is registered to read them from.

export const groupTitle = (id: CopyGroupId): string =>
    ({
        apps: t(`sandbox.copy.groups.apps`),
        accounts: t(`sandbox.copy.groups.accounts`),
        files: t(`sandbox.copy.groups.files`),
        agents: t(`sandbox.copy.groups.agents`),
        tools: t(`sandbox.copy.groups.tools`),
        conversations: t(`sandbox.copy.groups.conversations`),
    })[id];

const KIND_ICONS: Readonly<Record<CopyItemKind, IconName>> = {
    app: `apps`,
    browser: `globe`,
    "ai-account": `sparkles`,
    connection: `plug`,
    secret: `key`,
    repo: `git-branch`,
    files: `file`,
    instructions: `book`,
    settings: `cog`,
    role: `id-card`,
    skill: `knowledge`,
    automation: `automations`,
    workflow: `sitemap`,
    environment: `toolbox`,
    extension: `extensions`,
    conversations: `comments`,
};

export const itemIcon = (item: Pick<CopyItem, `kind` | `expandable`>): IconName => (item.expandable ? `folder` : KIND_ICONS[item.kind]);

const NAMED = 3;

/** The first few by name and how many more: "Discord, Obsidian, Telegram and 4 more". */
export const someNames = (items: readonly { readonly label: string }[]): string => {
    const named = items
        .slice(0, NAMED)
        .map((item) => item.label)
        .join(`, `);
    const more = items.length - NAMED;
    return more > 0 ? t(`sandbox.copy.andMore`, { names: named, count: more }) : named;
};

const facts = ({ bytes, changedAt }: { readonly bytes?: number | undefined; readonly changedAt?: number | undefined }): string =>
    [bytes === undefined || bytes === 0 ? undefined : formatBytes(bytes), changedAt === undefined ? undefined : formatDayMonth(changedAt)]
        .filter((part) => part !== undefined)
        .join(`, `);

/** What is here under the same name against what would come, for a thing that differs; the newer one here said outright. */
const replacesLine = (item: CopyItem): string | undefined => {
    const here = facts(item.here ?? {});
    const there = facts(item);
    if (here === `` || there === ``) {
        return undefined;
    }
    const newer = item.here?.changedAt !== undefined && item.changedAt !== undefined && item.here.changedAt > item.changedAt;
    return newer ? t(`sandbox.copy.newerHere`, { here, there }) : t(`sandbox.copy.hereAndThere`, { here, there });
};

/** The one thing about an item a person should know before taking it, under its name; none for most. */
export const itemNote = (item: CopyItem, credentials: boolean): string | undefined => {
    if (item.state === `blocked`) {
        return item.reason;
    }
    if (item.state === `changed`) {
        return replacesLine(item);
    }
    if (staysBehind(item, credentials)) {
        return t(`sandbox.copy.staysBehind`);
    }
    if (arrivesSignedOut(item, credentials)) {
        return t(`sandbox.copy.arrivesSignedOut`);
    }
    if (item.buildSteps === true) {
        return t(`sandbox.copy.ownBuildSteps`);
    }
    return item.reason ?? (item.signInAgain ? t(`sandbox.copy.signInHere`) : undefined);
};
