import { createHoldingsIndex, type Share } from "../../../conversations/actor/conversation-holdings.js";
import { ROSTER } from "../../../conversations/actor/subagent-roster.js";
import { CheckoutSpaceRefused } from "../../../system/resources/storage/checkout-space.js";
import { publishRuntimeChange } from "../../../seams/runtime-feed.js";
import { composeWithChildDiskRoom, resetChildDiskRoomLineForTest, stopChildDiskRoomWait } from "./child-disk-room.js";

const shares = new Map<string, Share>();
const holdings = createHoldingsIndex((holder, create) => {
    let share = shares.get(holder);
    if (share === undefined && create) {
        share = new Map();
        shares.set(holder, share);
    }
    return share;
}).holdings;

const servicesFor = (id: string) => {
    const row = { id, kind: "spawned", conversationId: id, status: "pending", startedAt: 0, endedAt: undefined, activityAt: 0, summary: "" };
    // SAFETY: this row supplies every field the disk-room seam reads or writes; other roster state is irrelevant here.
    holdings(ROSTER).hold("parent", id, row as never);
    const frames: unknown[] = [];
    let resolveUpdate!: () => void;
    const updated = new Promise<void>((resolve) => {
        resolveUpdate = resolve;
    });
    const fixture = {
        conversations: {
            holdings,
            send: async (_conversationId: string, event: unknown) => {
                frames.push(event);
                resolveUpdate();
            },
        },
    };
    // SAFETY: composeWithChildDiskRoom exercises only holdings and send from this service seam.
    const services = fixture as never;
    return { services, row, frames, updated };
};

afterEach(() => {
    resetChildDiskRoomLineForTest();
    holdings(ROSTER).clear();
    shares.clear();
});

const refusal = (): CheckoutSpaceRefused => new CheckoutSpaceRefused(1, 2);

test("a spawned child waits in the disk line, updates its row, and retries when it reaches the front", async () => {
    const id = "sub-disk-wait";
    const { services, row, frames, updated } = servicesFor(id);
    let attempts = 0;
    const result = composeWithChildDiskRoom(
        services,
        id,
        undefined,
        async () => {
            attempts += 1;
            if (attempts === 1) {
                throw refusal();
            }
            return "composed";
        },
        { retryMs: 20, now: () => 1_000 },
    );

    // The first refusal is visible before the timed retry begins.
    await updated;
    expect(row.status).toBe("pending");
    expect(row.summary).toContain("Waiting for disk space");
    expect(frames).toContainEqual({ kind: "frame", frame: { kind: "subagent_update", id, status: "pending", summary: row.summary } });
    await expect(result).resolves.toBe("composed");
    expect(attempts).toBe(2);
    expect(row.status).toBe("running");
    expect(row.summary).toBe("");
});

test("a cancelled child leaves the disk line without another checkout attempt", async () => {
    const id = "sub-disk-cancel";
    const { services, row, updated } = servicesFor(id);
    let attempts = 0;
    const result = composeWithChildDiskRoom(
        services,
        id,
        undefined,
        async () => {
            attempts += 1;
            throw refusal();
        },
        { retryMs: 60_000 },
    );
    await updated;
    stopChildDiskRoomWait(id);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(attempts).toBe(1);
    expect(row.status).toBe("pending");
});

// The rest of the line waits for the line to move, and the first in line for room to free, not for a clock (2026-12-07).
test("a child behind the first tries again the moment the one ahead leaves the line", async () => {
    const ahead = servicesFor("sub-disk-ahead");
    const behind = servicesFor("sub-disk-behind");
    const refusingOnce = (): (() => Promise<string>) => {
        let attempts = 0;
        return async () => {
            attempts += 1;
            if (attempts === 1) {
                throw refusal();
            }
            return "composed";
        };
    };
    const first = composeWithChildDiskRoom(ahead.services, "sub-disk-ahead", undefined, refusingOnce(), { retryMs: 60_000 });
    await ahead.updated;
    // Behind it, on a clock far past the test's own: only the line moving can start it in time.
    const second = composeWithChildDiskRoom(behind.services, "sub-disk-behind", undefined, refusingOnce(), { retryMs: 60_000 });
    await behind.updated;
    expect(behind.row.summary).toContain("second of 2");
    // The disk watch reaping makes room: the first in line hears it and goes, and the one behind follows it at once.
    publishRuntimeChange("disk");
    await expect(first).resolves.toBe("composed");
    await expect(second).resolves.toBe("composed");
});
