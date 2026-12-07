import type { MountEntry } from "./mountinfo.js";
import { followNetworkMounts, isNetworkMount, netdisksMoved } from "./network-mounts.js";

const mount = (fsType: string, mountPoint: string): MountEntry => ({ fsType, mountPoint, source: "x", mountOptions: [], superOptions: [] });
const LOCAL = [mount("overlay", "/"), mount("ext4", "/srv"), mount("proc", "/proc")];
const SHARE = mount("cifs", "/mnt/netdisk/nas");

test("SMB, NFS and a host's share are network mounts; the container's own disks are not", () => {
    expect([SHARE, mount("nfs4", "/data"), mount("9p", "/mnt/c")].every(isNetworkMount)).toBe(true);
    expect(LOCAL.some(isNetworkMount)).toBe(false);
});

test("the table is read at the start and again after each mount this daemon makes, and a change is told", async () => {
    let table: readonly MountEntry[] = LOCAL;
    const reads = jest.fn(async () => table);
    const mounts = followNetworkMounts({ mounts: reads });
    const heard = jest.fn();
    mounts.onChange(heard);
    await mounts.look();
    expect([mounts.active(), heard.mock.calls.length]).toEqual([false, 0]);

    table = [...LOCAL, SHARE];
    netdisksMoved();
    await mounts.look();
    expect([mounts.active(), heard.mock.calls.length]).toEqual([true, 1]);

    // Stopped, it no longer hears the daemon's mounts.
    mounts.stop();
    const before = reads.mock.calls.length;
    netdisksMoved();
    expect(reads.mock.calls.length).toBe(before);
});

test("a table that cannot be read keeps the last answer", async () => {
    let fail = false;
    const mounts = followNetworkMounts({
        mounts: async () => {
            if (fail) {
                throw new Error("EMFILE");
            }
            return [SHARE];
        },
    });
    await mounts.look();
    fail = true;
    await mounts.look();
    expect(mounts.active()).toBe(true);
    mounts.stop();
});
