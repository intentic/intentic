import type { Logger } from "pino";
import { type Activity, activityCell } from "../seams/gates/activity.js";
import { type MountEntry, readMountinfo } from "./mountinfo.js";

/* WHETHER A NETWORK FILESYSTEM IS MOUNTED HERE (2026-12-07). What parks libuv's pool threads for good is a mount that
   stops answering (system/resources/loop/io-pool-probe.ts): a local disk answers, slowly at worst, and a resolver gives up
   within its timeouts. So on a daemon nobody is using the pool's probe runs only while such a mount is held. The kernel
   pushes no mount change a process can wait on short of poll(2) on /proc (inotify sees nothing there), so the table is
   read at the moments it can have moved: at the start, after every mount and unmount this daemon makes (netdisk-links.ts),
   and whenever the owner of this answer asks (bootstrap/activity/daemon-activity.ts, as work ends: a share an agent
   mounted by hand during a turn). A filesystem missing from the list below costs only the idle probe: the probe still runs the
   moment work or a person arrives. */

// What answers over a network or from a host's share: SMB, NFS, a VM host's share, and the FUSE ones that fetch remotely.
const NETWORK_FS: ReadonlySet<string> = new Set([
    "cifs",
    "smb3",
    "smbfs",
    "nfs",
    "nfs4",
    "9p",
    "virtiofs",
    "ceph",
    "glusterfs",
    "fuse.glusterfs",
    "fuse.sshfs",
    "fuse.rclone",
    "fuse.s3fs",
    "fuse.gcsfuse",
    "davfs",
]);

export const isNetworkMount = (entry: Pick<MountEntry, "fsType">): boolean => NETWORK_FS.has(entry.fsType);

const moved = new Set<() => void>();

/** Says the mount table may have moved: called once this daemon mounted or unmounted a disk, however that ended. */
export const netdisksMoved = (): void => {
    for (const listener of moved) {
        listener();
    }
};

export interface NetworkMounts extends Activity {
    // Reads the table again; resolves once its answer stands.
    readonly look: () => Promise<void>;
    readonly stop: () => void;
}

export interface NetworkMountsOptions {
    // The kernel's mount table; a test hands its own.
    readonly mounts?: () => Promise<readonly MountEntry[]>;
    readonly logger?: Pick<Logger, "warn">;
}

/** Holds while a network filesystem is mounted anywhere in this container, by the last read of the mount table. */
export const followNetworkMounts = ({ mounts = readMountinfo, logger }: NetworkMountsOptions = {}): NetworkMounts => {
    const held = activityCell();
    // One read at a time, in order, so an older table never lands after a newer one.
    let chain: Promise<void> = Promise.resolve();
    const read = async (): Promise<void> => {
        try {
            held.set((await mounts()).some(isNetworkMount));
        } catch (error) {
            logger?.warn({ err: error }, "the mount table could not be read; whether a network share is mounted stays as last read");
        }
    };
    const look = (): Promise<void> => {
        chain = chain.then(read);
        return chain;
    };
    const heard = (): void => void look();
    moved.add(heard);
    void look();
    return {
        active: held.active,
        onChange: held.onChange,
        look,
        stop: () => {
            moved.delete(heard);
        },
    };
};
