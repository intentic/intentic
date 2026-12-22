import type { CiDiskTrouble } from "@intentic/sandbox-contract/schemas/ci-disk";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import { tellCiDisk } from "./tell-ci-disk.js";

const HOUR = 3_600_000;
const GB = 1e9;

const said = async (trouble: Partial<CiDiskTrouble>, leftAlone: readonly string[] = []): Promise<PushNotification | undefined> => {
    const sent: PushNotification[] = [];
    const push = async (notification: PushNotification) => {
        sent.push(notification);
        return { delivered: 1, failed: 0 };
    };
    const whole: CiDiskTrouble = { kind: "short", since: 0, drive: "C:", freeBytes: 45.1 * GB, totalBytes: 952.7 * GB, ...trouble };
    await tellCiDisk({ notify: push, withdraw: push }, { kind: "trouble", id: "omen", trouble: whole, leftAlone }, 13 * HOUR);
    return sent[0];
};

test("each word names the computer, the drive and what it means", async () => {
    expect(await said({ kind: "unkept" })).toMatchObject({ title: "Nothing keeps omen's CI disk", tag: "ci-disk-omen", requireInteraction: true });
    expect((await said({ kind: "stopped" }))?.body).toBe("C: has 45.1 GB free (4%). Its last report is 13 hours old.");
    expect((await said({ kind: "failing", problem: "docker does not answer" }))?.body).toContain("docker does not answer");
    expect((await said({ kind: "short" }, ["294 GB of runner sandboxes", "a turbo cache", "a third"]))?.body).toBe(
        "C: has 45.1 GB free (4%). Everything CI can fetch again is gone already. Not CI's: 294 GB of runner sandboxes; a turbo cache.",
    );
    expect((await said({ kind: "held" }))?.title).toBe("omen's CI runners are stopped: its disk is full");
});

test("its end replaces the word it was told in", async () => {
    const taken: PushNotification[] = [];
    await tellCiDisk(
        {
            notify: async () => ({ delivered: 0, failed: 0 }),
            withdraw: async (notification) => {
                taken.push(notification);
                return { delivered: 1, failed: 0 };
            },
        },
        { kind: "over", id: "omen", drive: "C:", freeBytes: 280 * GB },
        0,
    );
    expect(taken).toMatchObject([{ title: "omen's CI disk is kept again", tag: "ci-disk-omen" }]);
});
