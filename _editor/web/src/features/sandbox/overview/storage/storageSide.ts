import { StorageCategoryIdSchema } from "@intentic/sandbox-contract/schemas/metrics";
import { z } from "zod";
import type { SideInput } from "../../../../workbench/side/sideTabs";
import { t } from "@intentic/ui/i18n";
import type { IconName } from "@intentic/ui/icons";
import { DISK_GROUPS, type DiskGroup, type DiskTile } from "./map/diskMap";
import { STORAGE_GLYPH, storageCategoryLabel } from "./storageCategories";

// The core's disk side view: one category of the Disk card's map as a page beside the Overview, so pressing a tile never
// takes the reader off the card. Its input is built and parsed here, so the opener (SandboxStorageCard), the body
// (SideStorage.vue) and the registration (coreSideViews.ts) cannot disagree about what a disk tab holds.

export const STORAGE_SIDE_VIEW = `storage`;

// A group's tile for its categories too small to name (diskMap.ts mapRegions): its page lists them.
const SMALLER_KEY = { free: `smaller:free`, yours: `smaller:yours`, own: `smaller:own` } as const satisfies Record<DiskGroup, string>;

export const StoragePageKeySchema = z.union([StorageCategoryIdSchema, z.enum(SMALLER_KEY)]);
export type StoragePageKey = z.infer<typeof StoragePageKeySchema>;

/** The group whose small categories a page lists; undefined for a category's own page. */
export const smallerGroup = (key: StoragePageKey): DiskGroup | undefined => DISK_GROUPS.find((group) => SMALLER_KEY[group] === key);

/** What a page is called and drawn with, on the map's tile, its tab, its heading and a phone's sheet. */
export const storagePageLook = (key: StoragePageKey): { readonly title: string; readonly icon: IconName } => {
    const category = StorageCategoryIdSchema.safeParse(key).data;
    return category === undefined ? { title: t(`sandbox.storagePage.smaller`), icon: `ellipsis` } : { title: storageCategoryLabel(category), icon: STORAGE_GLYPH[category] };
};

export const StorageSideInputSchema = z.object({ category: StoragePageKeySchema });

export const storageSideInput = (category: StoragePageKey): SideInput => ({ category });

export const pageKeyOf = (tile: DiskTile): StoragePageKey => (tile.kind === `category` ? tile.id : SMALLER_KEY[tile.group]);
