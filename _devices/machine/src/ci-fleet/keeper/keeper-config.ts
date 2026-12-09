import { DEFAULT_RESERVE_MIN_GIB, DEFAULT_RESERVE_PERCENT } from "@intentic/sandbox-contract/schemas/host-reserve";
import { z } from "zod";

// The host drive's floor (`keeper.disk`): below it the keeper stops idle runners and starts none (disk-hold.ts). The
// last resort, under the host's reserve: the machine agent's reserve keeper rejects runner sandboxes first, so the floor
// is reached only when the owner or CI ate the reserve themselves. Its defaults follow the reserve's own: the floor is
// half the default reserve (5% of the drive, never under 25 GiB) and the hold lifts at the reserve itself. An owner who
// sets `diskReserveGb` below twice the floor should lower `keeper.disk` with it (`floorPercent`, `floorMinGb`): the hold
// would lift only at more free space than the reserve keeper then keeps, so runner sandboxes could keep CI held down.
const FLOOR_PERCENT = DEFAULT_RESERVE_PERCENT / 2;
const FLOOR_MIN_GIB = DEFAULT_RESERVE_MIN_GIB / 2;

export const KeeperDiskConfigSchema = z.object({
    enabled: z.boolean().default(true),
    // The filesystem to watch. Unset: the Windows drive C: (`/mnt/c`) inside WSL, whose own disk is a virtual one on
    // it; `/` on a native Linux host.
    path: z.string().min(1).optional(),
    // The floor is this share of the drive, never under `floorMinGb` GiB.
    floorPercent: z.number().min(0).max(50).default(FLOOR_PERCENT),
    floorMinGb: z.number().min(0).default(FLOOR_MIN_GIB),
    // The hold lifts only once this many floors are free, so a few GB freed do not start the fleet again at once. At 2,
    // the default reserve.
    releaseFactor: z.number().min(1).default(2),
});
export type KeeperDiskConfig = z.infer<typeof KeeperDiskConfigSchema>;

// The keeper's settings in /etc/intentic-ci/fleet.json (`keeper`): whether it starts runner units that are down, and the
// host drive's floor.
export const KeeperConfigSchema = z.object({
    enabled: z.boolean().default(true),
    disk: KeeperDiskConfigSchema.default(KeeperDiskConfigSchema.parse({})),
});
