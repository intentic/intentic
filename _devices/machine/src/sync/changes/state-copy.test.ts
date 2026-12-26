import { STATE_COPY_EVERY_MS } from "@intentic/sandbox-contract/sync/state-copy";
import type { Pairing, StateCopyRecord } from "../config.js";
import { createStateCopies } from "./state-copy.js";

/* ONE COPY PER NUMBER THE SANDBOX OFFERS, AND NONE IT DOES NOT. The copy itself is Mutagen's (makeStateCopy); what is held
   here is when one is asked for, and that only the sandbox's own word turns it on or off. */
const MINUTE = 60_000;

const device = (over: Partial<Pairing> = {}) => {
    const world = {
        pairing: { sandboxUrl: "https://a.example/", sandboxId: "a", mode: "sync", localDir: "/w/a", syncToken: "tok", ...over } as Pairing | undefined,
        now: 1_000 * MINUTE,
        copies: 0,
        outcome: undefined as string | undefined,
        // Held open until the test lets the copy end.
        gate: Promise.resolve(),
        notes: [] as Partial<StateCopyRecord>[],
        said: [] as string[],
    };
    const copies = createStateCopies({
        pairing: () => world.pairing,
        note: async (_sandboxId, change) => {
            world.notes.push(change);
            if (world.pairing !== undefined) {
                world.pairing = { ...world.pairing, stateCopy: { wanted: false, ...world.pairing.stateCopy, ...change } };
            }
        },
        copy: async () => {
            world.copies += 1;
            await world.gate;
            return world.outcome;
        },
        say: (line) => void world.said.push(line),
        now: () => world.now,
    });
    const settled = async (): Promise<void> => await new Promise((resolve) => setTimeout(resolve, 0));
    const say = async (said: Parameters<typeof copies.said>[1]): Promise<void> => {
        copies.said("a", said);
        await settled();
    };
    const pass = async (after = 5_000): Promise<void> => {
        world.now += after;
        copies.pass();
        await settled();
    };
    return { world, copies, say, pass, settled };
};

describe("createStateCopies", () => {
    it("makes one copy for one number, however often it is said, and keeps when", async () => {
        const { world, say, pass } = device();
        await say({ wanted: true, run: 5 });
        for (let times = 0; times < 20; times += 1) {
            await say({ wanted: true, run: 5 });
            await pass();
        }
        expect(world.copies).toBe(1);
        expect(world.pairing?.stateCopy).toEqual({ wanted: true, run: 5, at: 1_000 * MINUTE, failure: undefined });
        await say({ wanted: true, run: 6 });
        expect(world.copies).toBe(2);
    });

    it("copies nothing while it is only wanted, which is a sandbox whose disk is busy", async () => {
        const { world, say, pass } = device();
        await say({ wanted: true });
        for (let hour = 0; hour < 24; hour += 1) {
            await pass(60 * MINUTE);
        }
        expect(world.copies).toBe(0);
        expect(world.pairing?.stateCopy?.wanted).toBe(true);
    });

    it("copies nothing for a sandbox that says no, or says nothing because it is older than the choice", async () => {
        for (const said of [{ wanted: false }, undefined]) {
            const { world, say, pass } = device();
            await say(said);
            await pass();
            expect([world.copies, world.notes]).toEqual([0, []]);
        }
    });

    it("turns off when the sandbox says so, the last copy still told, and not when it stops answering or cannot tell", async () => {
        const { world, copies, say, pass } = device({ stateCopy: { wanted: true, run: 5, at: 9 } });
        copies.lost("a");
        await pass(60 * MINUTE);
        await say({});
        expect([world.pairing?.stateCopy, world.copies]).toEqual([{ wanted: true, run: 5, at: 9 }, 0]);
        await say({ wanted: false });
        expect(world.pairing?.stateCopy).toMatchObject({ wanted: false, run: 5, at: 9 });
    });

    it("reads a sandbox gone back to an older build as one where nobody chose it", async () => {
        const { world, say } = device({ stateCopy: { wanted: true, run: 5, at: 9 } });
        await say(undefined);
        expect(world.pairing?.stateCopy?.wanted).toBe(false);
    });

    it("drops an offer it could not take once the sandbox is out of reach: its disk may be busy by the time it is back", async () => {
        const { world, copies, say, pass } = device({ ownerPausedAt: 1 });
        await say({ wanted: true, run: 5 });
        copies.lost("a");
        world.pairing = { ...(world.pairing as Pairing), ownerPausedAt: undefined };
        await pass();
        expect(world.copies).toBe(0);
        await say({ wanted: true, run: 5 });
        expect(world.copies).toBe(1);
    });

    it("waits out whatever holds the folder's sync, and takes the copy still offered after it", async () => {
        const { world, say, pass } = device({ lowDisk: { since: 1, freeBytes: 1, totalBytes: 2 } });
        await say({ wanted: true, run: 5 });
        await pass();
        expect(world.copies).toBe(0);
        world.pairing = { ...(world.pairing as Pairing), lowDisk: undefined };
        await pass();
        expect(world.copies).toBe(1);
    });

    it("says why a copy did not finish, tries the same one again ten minutes later, and forgets it once it is made", async () => {
        const { world, say, pass } = device();
        world.outcome = "connection cut";
        await say({ wanted: true, run: 5 });
        expect(world.pairing?.stateCopy).toEqual({ wanted: true, failure: "connection cut" });
        await pass(STATE_COPY_EVERY_MS - 1);
        expect(world.copies).toBe(1);
        world.outcome = undefined;
        await pass(1);
        expect(world.copies).toBe(2);
        expect(world.pairing?.stateCopy).toMatchObject({ run: 5, failure: undefined });
    });

    it("runs one at a time, and a copy cut off by being turned off is no failure", async () => {
        const { world, say, pass, settled } = device();
        let end = (): void => {};
        world.gate = new Promise((resolve) => {
            end = resolve;
        });
        world.outcome = "session terminated";
        await say({ wanted: true, run: 5 });
        await say({ wanted: true, run: 6 });
        await pass();
        expect(world.copies).toBe(1);
        await say({ wanted: false });
        end();
        await settled();
        expect(world.pairing?.stateCopy).toEqual({ wanted: false, failure: undefined });
    });

    it("is never made into a project's folder, nor before a folder's own files were compared with the sandbox's", async () => {
        for (const over of [{ project: true as const, remoteDir: "/work/app" }, { adoptFolder: true as const }]) {
            const { world, say } = device(over);
            await say({ wanted: true, run: 5 });
            expect(world.copies).toBe(0);
        }
    });

    it("writes it down again for a pairing set up anew, which starts without it", async () => {
        const { world, say, pass } = device();
        await say({ wanted: true, run: 5 });
        const { stateCopy: _dropped, ...fresh } = world.pairing as Pairing;
        world.pairing = fresh;
        await pass();
        await say({ wanted: true, run: 6 });
        expect(world.pairing?.stateCopy).toMatchObject({ wanted: true, run: 6 });
    });
});
