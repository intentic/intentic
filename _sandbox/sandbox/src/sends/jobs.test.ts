import { SEND_KEPT_MS } from "@intentic/sandbox-contract/schemas/sends";
import { workHolds } from "../seams/restart/work-holds.js";
import { createSends, SendFailed, type SendProgress } from "./jobs.js";

/* A person's sends: how each stands while it goes and after, whose they are, and that the sandbox stays awake for one. */

const settled = async (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const bench = () => {
    let now = 1000;
    const failures: unknown[] = [];
    const sends = createSends({ now: () => now, changed: () => undefined, failed: (error) => failures.push(error) });
    return { sends, failures, later: (ms: number) => void (now += ms) };
};

test("one goes, says how far it is, holds the sandbox awake, and stays listed for a while once there", async () => {
    const { sends, later } = bench();
    let progress: SendProgress | undefined;
    let land = (): void => undefined;
    const job = sends.start("ada", ["film.mp4"], async (given) => {
        progress = given;
        await new Promise<void>((resolve) => (land = resolve));
        return { paths: ["downloads/film.mp4"] };
    });
    await settled();
    progress?.sized(100);
    progress?.moved(40);
    expect(sends.list("ada")).toEqual([{ id: job.id, state: "sending", names: ["film.mp4"], sentBytes: 40, totalBytes: 100, startedAt: 1000 }]);
    expect(sends.list("bob")).toEqual([]);
    expect(workHolds().map(({ label }) => label)).toEqual(["sending files"]);
    later(500);
    land();
    await settled();
    expect(sends.list("ada")).toEqual([expect.objectContaining({ state: "sent", sentBytes: 100, endedAt: 1500, paths: ["downloads/film.mp4"] })]);
    expect(workHolds()).toEqual([]);
    later(SEND_KEPT_MS + 1);
    expect(sends.list("ada")).toEqual([]);
});

test("one that fails says why where that was worded, and only that something did where it was not", async () => {
    const { sends, failures } = bench();
    sends.start("ada", ["a"], async () => {
        throw new SendFailed("That sandbox did not answer.");
    });
    await settled();
    expect(sends.list("ada")[0]).toMatchObject({ state: "failed", error: "That sandbox did not answer." });
    expect(failures).toEqual([]);
    const fault = new Error("EPIPE /history/secret");
    sends.start("bob", ["b"], async () => {
        throw fault;
    });
    await settled();
    expect(sends.list("bob")[0]?.error).not.toContain("secret");
    expect(failures).toEqual([fault]);
});

test("only its own sender stops one", async () => {
    const { sends } = bench();
    const job = sends.start(
        "ada",
        ["a"],
        async ({ signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    await settled();
    expect(sends.stop("bob", job.id)).toBe(false);
    expect(sends.stop("ada", job.id)).toBe(true);
    await settled();
    expect(sends.list("ada")[0]?.state).toBe("stopped");
});
