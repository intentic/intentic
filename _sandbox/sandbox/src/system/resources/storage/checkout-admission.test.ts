import { limitHistorySpaceByHostDisk, readHistorySpace, reserveCheckoutSpace } from "./checkout-admission.js";
import { GIB } from "./checkout-space.js";
import { createDiskLedger } from "./disk-room/disk-ledger.js";
import type { DiskRoom } from "./disk-room/disk-room.js";
import { opt } from "../../../opt.js";

// Each case its own ledger: the daemon's is one for the whole process.
const own = (read: () => Promise<{ freeBytes: number; totalBytes: number }>, owner?: string) => ({ read, owner, ledger: createDiskLedger() });

test("concurrent checkouts promise the available room until their writes finish", async () => {
    const read = async () => ({ freeBytes: 20 * GIB, totalBytes: 100 * GIB });
    const ledger = createDiskLedger();
    const release = await reserveCheckoutSpace("concurrent", 10 * GIB, { read, ledger });
    try {
        await expect(reserveCheckoutSpace("concurrent", 6 * GIB, { read, ledger })).rejects.toThrow("too little to give this conversation its own copy");
        // One ledger for the daemon's one disk: an offload tree or another root promises in the same book.
        await expect(reserveCheckoutSpace("offload", 6 * GIB, { read, ledger })).rejects.toThrow("too little");
    } finally {
        release();
    }
    const releaseNext = await reserveCheckoutSpace("concurrent", 10 * GIB, { read, ledger });
    releaseNext();
});

test("a conversation told of the floor can send anyway above the critical level, until a reading has room again", async () => {
    let freeBytes = 50 * GIB;
    const read = async () => ({ freeBytes, totalBytes: 1000 * GIB });
    const ledger = createDiskLedger();
    const as = (owner: string) => ({ read, owner, ledger });
    await expect(reserveCheckoutSpace("told", 31 * GIB, as("c1"))).rejects.toThrow("The sandbox's disk has 53.7 GB free");
    await expect(reserveCheckoutSpace("told", 31 * GIB, as("c2"))).rejects.toThrow("The sandbox's disk has 53.7 GB free");
    (await reserveCheckoutSpace("told", 31 * GIB, as("c1")))();
    await expect(reserveCheckoutSpace("told", 31 * GIB, as("c1-elsewhere"))).rejects.toThrow("too little");
    freeBytes = 100 * GIB;
    (await reserveCheckoutSpace("told", GIB, as("c1")))();
    freeBytes = 7 * GIB;
    await expect(reserveCheckoutSpace("told", GIB, as("c1"))).rejects.toThrow("The sandbox's disk has 7.5 GB free");
});

test("a warning already given never lets through a checkout the disk cannot hold", async () => {
    const read = async () => ({ freeBytes: 2 * GIB, totalBytes: 1000 * GIB });
    const told = own(read, "c1");
    await expect(reserveCheckoutSpace("full", 3 * GIB, told)).rejects.toThrow("too little");
    await expect(reserveCheckoutSpace("full", 3 * GIB, told)).rejects.toThrow("The sandbox's disk has 2.1 GB free");
    const unowned = own(read);
    await expect(reserveCheckoutSpace("unowned", GIB, unowned)).rejects.toThrow("too little");
    await expect(reserveCheckoutSpace("unowned", GIB, unowned)).rejects.toThrow("too little");
});

describe("a runner whose host keeps a reserve", () => {
    const reserve = (roomBytes: number, at: number, rejection?: { slug: string; since: number; reason: string }): DiskRoom & { readonly kind: "reserve" } => ({
        kind: "reserve",
        roomBytes,
        reserveBytes: 95 * GIB,
        drive: "C:\\",
        at,
        ...opt("rejection", rejection),
    });
    const ownSpace = async () => ({ freeBytes: 500 * GIB, totalBytes: 1000 * GIB });

    test("admits a checkout only within the room its host leaves less what is promised, and no second press goes past it", async () => {
        let now = 1_000;
        const ledger = createDiskLedger(() => now);
        const room = async () => reserve(20 * GIB, now);
        const admission = { read: ownSpace, owner: "c1", ledger, room };
        const first = await reserveCheckoutSpace("runner-history", 12 * GIB, { ...admission, job: "c1" });
        const refused = reserveCheckoutSpace("runner-history", 12 * GIB, { ...admission, job: "c2" });
        await expect(refused).rejects.toThrow(
            /no room for this conversation's own copy of the workspace \(about 12\.9 GB\): C:\\ keeps 102 GB free for its owner and CI, and this runner may add 8\.6 GB more/u,
        );
        // The floor's warn-once escape is the owner's own disk's; under a reserve the same press is refused again.
        await expect(reserveCheckoutSpace("runner-history", 12 * GIB, { ...admission, job: "c2" })).rejects.toThrow("no room");
        now = 2_000;
        first();
        // Let go at 2000: a reading the host took at 1000 does not show what it wrote yet, so it still counts.
        await expect(reserveCheckoutSpace("runner-history", 12 * GIB, { ...admission, room: async () => reserve(20 * GIB, 1_500) })).rejects.toThrow("no room");
        (await reserveCheckoutSpace("runner-history", 12 * GIB, { ...admission, room: async () => reserve(20 * GIB, 2_500) }))();
    });

    test("takes no checkout at all while the host wants its disk back, in the host's words", async () => {
        const room = async () => reserve(500 * GIB, 1_000, { slug: "runner-omen", since: 900, reason: "omen's C: drive is under the 95 GB it keeps for its owner." });
        await expect(reserveCheckoutSpace("runner-history", GIB, { read: ownSpace, owner: "c1", ledger: createDiskLedger(), room })).rejects.toThrow(
            "This runner takes no new checkout while its machine wants its disk back: omen's C: drive is under the 95 GB it keeps for its owner.",
        );
    });

    test("gives a conversation its checkout again once the drive is back, within the runner's room, while the host still waits to lift its rejection", async () => {
        const ledger = createDiskLedger(() => 1_000);
        const rejected = reserve(0, 1_000, { slug: "runner-omen", since: 900, reason: "C: had 86.2 GB free." });
        const back = { read: ownSpace, owner: "c1", ledger, room: async () => ({ ...rejected, recoveredBytes: 20 * GIB }) };
        const release = await reserveCheckoutSpace("runner-history", 12 * GIB, back);
        // What it was let in with is promised, so the next one has only the rest of the room.
        await expect(reserveCheckoutSpace("runner-history", 12 * GIB, { ...back, owner: "c2" })).rejects.toThrow("wants its disk back");
        release();
        // An agent's own start names nobody, and waits for the host to lift it.
        await expect(reserveCheckoutSpace("runner-history", GIB, { ...back, owner: undefined })).rejects.toThrow("wants its disk back");
    });

    test("a turn holds its checkout's promise until what it grew is measured", async () => {
        const now = 1_000;
        const ledger = createDiskLedger(() => now);
        const room = async () => reserve(20 * GIB, now + 60_000);
        const endTurn = ledger.hold("c1");
        const written = await reserveCheckoutSpace("runner-history", 12 * GIB, { read: ownSpace, ledger, room, job: "c1" });
        written();
        await expect(reserveCheckoutSpace("runner-history", 12 * GIB, { read: ownSpace, ledger, room, job: "c2" })).rejects.toThrow("no room");
        endTurn();
        (await reserveCheckoutSpace("runner-history", 12 * GIB, { read: ownSpace, ledger, room, job: "c2" }))();
    });
});

test("a root daemon counts the filesystem's reserved blocks as free, any other writer only the available ones", async () => {
    // Separate statfs readings can change under concurrent writes; pin a volume with a distinct reserve instead.
    const readVolume = async (root: string) => {
        expect(root).toBe("runner-history");
        return { type: 0xef53, bsize: 4096, frsize: 4096, blocks: 100, bfree: 20, bavail: 5, files: 100, ffree: 80 };
    };
    expect(await readHistorySpace("runner-history", true, readVolume)).toEqual({ freeBytes: 81920, totalBytes: 409600 });
    expect(await readHistorySpace("runner-history", false, readVolume)).toEqual({ freeBytes: 20480, totalBytes: 409600 });
});

test("a Windows drive caps a dense VHDX using its reusable backing-file space", () => {
    const space = limitHistorySpaceByHostDisk(
        { freeBytes: 624_000_000_000, totalBytes: 1_000_000_000_000 },
        {
            v: 1,
            at: Date.now(),
            engine: "intentic",
            drive: "C:\\",
            driveFreeBytes: 18_500_000_000,
            driveTotalBytes: 1_000_000_000_000,
            backingPath: "C:\\Users\\marta\\ext4.vhdx",
            backingBytes: 376_000_000_000,
        },
    );

    expect(space).toEqual({
        freeBytes: 18_500_000_000,
        totalBytes: 394_500_000_000,
        limitedBy: { drive: "C:\\", driveFreeBytes: 18_500_000_000 },
        hostDriveTotalBytes: 1_000_000_000_000,
    });
});
