// The host clause of memory-room.mjs's verdict, apart so that file stays under its size: why work nobody is waiting on
// should wait for the machine this sandbox runs on. Pure; memory-room.mjs `hostWait` is its one caller.
const GIB = 1024 ** 3;
const gib = (bytes) => `${(bytes / GIB).toFixed(1)} GiB`;

// (2026-11-02) Why work nobody is waiting on should wait for the machine this sandbox runs on, or undefined while it need
// not. Everything else here reads the sandbox's own cgroup and the kernel under it, which on a Windows PC is Docker
// Desktop's WSL2 VM: on 2026-11-02 that VM read as roomy while Windows had 1.1 GB left and froze for 43 s. The daemon adds
// `reading.host` from what the host's agent last said (hosts/host-memory.ts), only while that is fresh, so a reading
// without it is "no host to answer to", never "no room". Work waits while starting it would take the host below its
// line (the 2026-12-26 note below). Only the work's own cost counts here: the person's share in `needBytes` is room inside
// the sandbox, which the sandbox's own figures already keep.
//
// (2026-11-26, the shinobi-society audit) ONLY WHAT THE VM WOULD TAKE BACK FROM THE HOST COUNTS. rog gives its VM 22 GiB
// of 31.4 and the VM keeps it, so Windows sat under its 3.1 GiB line all day, and 698 of 743 heavy commands since the
// daemon's start waited the full two minutes here and then started anyway: a fixed delay that spared Windows nothing.
// Work inside the VM takes from Windows only the VM's free memory that free page reporting has already handed back
// (`vmReportableBytes`, the guest's free blocks at or above the reporting order): its page cache and its stranded free
// memory are charged to Windows already, and a build that reclaims them takes nothing more. So the work is charged the
// smaller of its cost and what is reportable, after the work that just started has taken its share of that; and work
// that would take nothing is never held, though Windows may already be under its line. A reading without the guest's
// figures (no machine agent that reads them, a PC with room, which the agent does not probe) charges the whole cost, as
// before.
//
// (2026-12-26) THE GUEST'S FIGURE IS THE ONE THIS KERNEL HAS NOW, AND THE LINE IS WHERE THE PC THRASHES. In 19 days 177
// of the 276 hours heavy work waited were waited here, with two faults left:
// - The machine's agent probes the VM every five minutes or so and only while the PC is short, so its figure was missing
//   in 1,437 of 8,622 minutes (the work was then charged whole) and half the time over 3 minutes old. The VM's free
//   memory swings between 0.3 and 6 GiB within a minute. This sandbox runs on that very kernel, so the reading counts
//   its free blocks itself (memory-room.mjs `reportableOf`); the agent's figure stands in where it cannot.
// - What had to be left was a tenth of the PC, 4 GiB of rog's 63, though it froze at 1.1 and had less than 1.5 GiB in 2
//   of those 8,622 minutes. What must be left now is the 1.5 GiB floor under which it thrashed and 1 GiB more, for what
//   Windows' own programs take between two readings. Replayed over six days, that waits a third as long as the tenth
//   did, and with the guest's own figure fewer starts take Windows under its floor (700 against 980).
//
// AN AGENT TURN ANSWERS TO THE MACHINE ONLY DOWN TO THAT FLOOR (2026-11-19). Its own runtime is a few hundred megabytes,
// and its heavy commands each queue for the host on their own. Held to the reserve, the shinobi-society sandbox's
// subagents waited ten minutes and failed, again and again, while the laptop's other sandboxes left 1.5 to 3.7 GiB of its
// 31.4 GiB, which no waiting in here could change (`floorOnly`).
export const HOST_FLOOR_BYTES = 1.5 * GIB;
export const HOST_MARGIN_BYTES = GIB;

/** The floor under which `host` thrashes, never above its own reserve. */
export const hostFloorBytes = (host) => Math.min(host.reserveBytes, HOST_FLOOR_BYTES);

/** The line under which heavy work waits for `host`, never above its own reserve. */
const hostHeavyLineBytes = (host) => Math.min(host.reserveBytes, HOST_FLOOR_BYTES + HOST_MARGIN_BYTES);

/**
 * Free memory `host` leaves for new work inside the VM, in bytes; `undefined` when the host does not bind it
 * (Windows is at or above its heavy-work line even if the VM took back every reportable byte it handed Windows).
 * Mirrors `hostShortOf`: below `HOST_FLOOR_BYTES` nothing fits; otherwise returns what remains above the floor
 * after `pending` bytes already admitted against `reportableBytes`.
 */
export const hostRoomBytes = (host, reservedBytes = 0, reportableBytes) => {
    const floorLine = hostFloorBytes(host);
    const heavyLine = hostHeavyLineBytes(host);
    const reportable = reportableBytes ?? host.vmReportableBytes ?? Number.POSITIVE_INFINITY;
    if (host.availableBytes >= heavyLine && host.availableBytes - reportable >= heavyLine) {
        return undefined;
    }
    const pending = Math.min(reservedBytes, reportable);
    return Math.max(0, host.availableBytes - floorLine - pending);
};

/**
 * Why work of `costBytes` waits for `host`, or undefined while it need not. `reportableBytes` is what the guest kernel has
 * free now that Windows would have to give back (absent, what the host's agent last read of it); `floorOnly` holds an
 * agent turn only to the host's floor.
 */
export const hostShortOf = (host, costBytes, reservedBytes, { reportableBytes, floorOnly = false } = {}) => {
    if (host === undefined) {
        return undefined;
    }
    const reportable = reportableBytes ?? host.vmReportableBytes ?? Number.POSITIVE_INFINITY;
    const pending = Math.min(reservedBytes, reportable);
    const charge = Math.min(costBytes, reportable - pending);
    const line = floorOnly ? hostFloorBytes(host) : hostHeavyLineBytes(host);
    if (charge <= 0 || host.availableBytes - line - pending >= charge) {
        return undefined;
    }
    const held = pending > 0 ? `, ${gib(pending)} of it held for work that just started` : "";
    const taken = Number.isFinite(reportable) && charge < costBytes ? `; this work would take ${gib(charge)} of it back into the WSL VM` : "";
    return `${host.name}, the machine this sandbox runs on, is low on memory: it has ${gib(host.availableBytes)} available of ${gib(host.totalBytes)}${held}${taken}, and heavy work waits while starting it would leave it under ${gib(line)}`;
};
