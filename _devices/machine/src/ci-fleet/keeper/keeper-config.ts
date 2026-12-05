import { z } from "zod";

// The host drive's floor (`keeper.disk`): below it the keeper stops idle runners and starts none (disk-hold.ts).
export const KeeperDiskConfigSchema = z.object({
    enabled: z.boolean().default(true),
    // The filesystem to watch. Unset: the Windows drive C: (`/mnt/c`) inside WSL, whose own disk is a virtual one on
    // it; `/` on a native Linux host.
    path: z.string().min(1).optional(),
    // The floor is this share of the drive, never under `floorMinGb`.
    floorPercent: z.number().min(0).max(50).default(5),
    floorMinGb: z.number().min(0).default(25),
    // The hold lifts only once this many floors are free, so a few GB freed do not start the fleet again at once.
    releaseFactor: z.number().min(1).default(2),
});
export type KeeperDiskConfig = z.infer<typeof KeeperDiskConfigSchema>;

// The keeper's settings in /etc/intentic-ci/fleet.json (`keeper`): whether it starts runner units that are down, and the
// host drive's floor.
export const KeeperConfigSchema = z.object({
    enabled: z.boolean().default(true),
    disk: KeeperDiskConfigSchema.default(KeeperDiskConfigSchema.parse({})),
});
