import type { StorageCategoryId, StorageCategoryUsage } from "@intentic/sandbox-contract/schemas/metrics";
import type { DiskGroup } from "./map/diskMap";
import { t } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";

// What each disk category is called and why it holds what it holds, in the reader's language. Looked up when drawn,
// never built once at import, so switching language redraws them.

export interface StorageCategoryText {
    readonly label: string;
    readonly reason: string;
    // What cleaning it costs, said in the confirm before anything goes; only a category the daemon asks about has one.
    readonly warning?: string;
}

export const storageCategoryLabel = (id: StorageCategoryId): string => t(`sandbox.storageCategories.${id}.label`);

export const storageCategoryText = ({ id, cleanability }: Pick<StorageCategoryUsage, "id" | "cleanability">): StorageCategoryText => ({
    label: storageCategoryLabel(id),
    reason: t(`sandbox.storageCategories.${id}.reason`),
    ...(cleanability === `confirm` ? { warning: t(`sandbox.storageCategories.${id}.warning`) } : {}),
});

// A glyph per category from the app's own pack, the one it is drawn with on the map, at the head of its page, on that
// page's tab and in the clean-up list, so a category learned in one of them is found by eye in the others.
export const STORAGE_GLYPH = {
    workspace: `folder`,
    conversations: `comments`,
    checkouts: `folders`,
    restorePoints: `history`,
    repositories: `git-branch`,
    engines: `robot`,
    indexes: `search`,
    extensions: `extensions`,
    docker: `docker`,
    state: `cog`,
    other: `question-circle`,
    trash: `trash`,
    backups: `save`,
    exports: `cloud-download`,
    artifacts: `image`,
    browserCaptures: `camera`,
    browserProfiles: `key`,
    modelWeights: `cpu`,
    toolCaches: `toolbox`,
    logs: `terminal`,
    scratch: `file-edit`,
    packageStores: `box`,
    buildCaches: `hammer`,
    buildOutputs: `boxes`,
    references: `library`,
} as const satisfies Record<StorageCategoryId, IconName>;

// What kind of space a stretch of the disk is (diskMap.ts groupOf), or the stretch no category holds.
export const diskGroupLabel = (key: DiskGroup | `outside`): string => t(`sandbox.diskMap.${key}`);
