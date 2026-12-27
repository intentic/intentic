import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import type { Member, MembersStore } from "../../auth/auth.js";
import type { MountEntry } from "../../netdisk/mountinfo.js";
import { createPcDownloads, PC_DOWNLOADS, type PcDownloads, type PcDownloadsInput, pcDownloadsAt, type PcDownloadsPorts } from "./pc-downloads.js";

// The mount table a kernel would keep, as `mount` and `umount` are asked to change it: a suite may not mount.

let home: string;
let own: string;
let table: MountEntry[];
let roster: Member[];
let refuseMapped: boolean;
let refuseUnmount: boolean;
let stop: () => void;

const at = (mountPoint: string, source: string, options: string): MountEntry => ({ mountPoint, fsType: "xfs", source, mountOptions: options.split(","), superOptions: [] });
const given = (): MountEntry => at(PC_DOWNLOADS, "/dev/mapper/data", "rw");

const ports: PcDownloadsPorts = {
    mounts: async () => [...table],
    mount: async (args) => {
        const [source, target] = args.slice(-2);
        const options = args[args.indexOf("-o") + 1] ?? "";
        if (refuseMapped && options.includes("idmap")) {
            throw new Error("mount_setattr() failed: cannot set ID-mapping: Invalid argument.");
        }
        table.push(at(target ?? "", source ?? "", options));
    },
    unmount: async (target) => {
        if (refuseUnmount) {
            throw new Error("umount: must be superuser to unmount.");
        }
        table.splice(table.findLastIndex((entry) => entry.mountPoint === target), 1);
    },
    ownerOf: async () => ({ uid: 1000, gid: 1000 }),
};

const members: MembersStore = {
    list: async () => [...roster],
    add: async (email, { tier }) => void roster.push({ email, tier }),
    remove: async (email) => void (roster = roster.filter((member) => member.email !== email)),
};

let policyIsAnother: () => Promise<void>;
const onPolicy: PcDownloadsInput["onPolicy"] = (listener) => {
    policyIsAnother = listener;
    return () => undefined;
};
const started = async (): Promise<PcDownloads> => {
    const downloads = createPcDownloads({ home, members, rosters: [join(home, "identity/members.json")], onPolicy, ports, logger: { info: () => undefined, warn: () => undefined } });
    stop = await downloads.start();
    return downloads;
};
const standing = (): string[] => table.map((entry) => `${entry.source} ${entry.mountPoint} ${entry.mountOptions.join(",")}`).slice(1);

beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "pc-downloads-"));
    own = join(home, "Downloads");
    await mkdir(join(home, "identity"));
    table = [given()];
    roster = [];
    refuseMapped = false;
    refuseUnmount = false;
    stop = () => undefined;
});
afterEach(async () => {
    stop();
    await rm(home, { recursive: true, force: true });
});

describe("the PC's Downloads in the sandbox it came with", () => {
    test("are the sandbox's own while the owner is alone, what is made there the person's", async () => {
        await started();
        expect(standing()).toEqual([`${PC_DOWNLOADS} ${own} X-mount.idmap=u:1000:0:1 g:1000:0:1`]);
        expect(pcDownloadsAt()).toBe(own);
        // The daemon started again in the same container.
        stop();
        await started();
        expect(standing()).toHaveLength(1);
    });

    test("are nowhere, and nothing is spoken of, where no PC gave any", async () => {
        table = [];
        await started();
        expect(table).toEqual([]);
        expect(pcDownloadsAt()).toBeUndefined();
    });

    test("go before somebody is let in, the way in covered with them, and come back once the owner is alone", async () => {
        const { members: watched } = await started();
        let seen: string[] = [];
        const { add } = members;
        members.add = async (...args) => {
            seen = standing();
            await add(...args);
        };
        try {
            await watched.add("ada@example.com", { tier: "maintainer" });
        } finally {
            members.add = add;
        }
        const covered = [`intentic-cover ${PC_DOWNLOADS} ro,size=4k,mode=700`];
        expect(seen).toEqual(covered);
        expect(standing()).toEqual(covered);
        expect(pcDownloadsAt()).toBeUndefined();
        await watched.remove("ada@example.com");
        expect(standing()).toEqual([`${PC_DOWNLOADS} ${own} X-mount.idmap=u:1000:0:1 g:1000:0:1`]);
        expect(pcDownloadsAt()).toBe(own);
    });

    test("go once the roster's file says somebody is in who was not let in here", async () => {
        await started();
        roster = [{ email: "ada@example.com", tier: "maintainer" }];
        await writeFile(join(home, "identity/members.json"), "{}");
        await waitFor(() => expect(standing()).toEqual([`intentic-cover ${PC_DOWNLOADS} ro,size=4k,mode=700`]));
    });

    test("go once an organisation's admins are in", async () => {
        await started();
        roster = [{ email: "admin@example.com", tier: "maintainer" }];
        await policyIsAnother();
        expect(pcDownloadsAt()).toBeUndefined();
    });

    test("stay out where nobody can say who comes in", async () => {
        await rm(join(home, "identity"), { recursive: true });
        await writeFile(join(home, "identity"), "no directory");
        await started();
        expect(standing()).toEqual([`intentic-cover ${PC_DOWNLOADS} ro,size=4k,mode=700`]);
    });

    test("nobody is let in while the folder cannot be taken away", async () => {
        const { members: watched } = await started();
        refuseUnmount = true;
        await expect(watched.add("ada@example.com", { tier: "maintainer" })).rejects.toThrow("must be superuser");
        expect(roster).toEqual([]);
    });

    test("stay out of a sandbox others are in when it starts, and of one whose roster cannot be read", async () => {
        roster = [{ email: "ada@example.com", tier: "maintainer" }];
        await started();
        expect(standing()).toEqual([`intentic-cover ${PC_DOWNLOADS} ro,size=4k,mode=700`]);
        stop();
        table = [given()];
        const { list } = members;
        members.list = async () => Promise.reject(new Error("EACCES"));
        try {
            await started();
        } finally {
            members.list = list;
        }
        expect(standing()).toEqual([`intentic-cover ${PC_DOWNLOADS} ro,size=4k,mode=700`]);
    });

    test("stand beside what the sandbox's own apps saved, which they would hide", async () => {
        await mkdir(own);
        await writeFile(join(own, "report.pdf"), "%PDF");
        await started();
        expect(pcDownloadsAt()).toBe(join(own, "PC"));
    });

    test("are read-only where what is made there could not be the person's", async () => {
        refuseMapped = true;
        await started();
        expect(standing()).toEqual([`${PC_DOWNLOADS} ${own} ro`]);
    });
});
