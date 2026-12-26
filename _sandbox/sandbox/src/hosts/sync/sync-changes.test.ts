import { STATE_DIR } from "@intentic/constants";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { batchCarried, createSyncChangeFeed } from "./sync-changes.js";

describe("batchCarried", () => {
    test("a batch of only ignored paths moves nothing: a transcript, a dependency install, a build", () => {
        expect(batchCarried([`${STATE_DIR}/records/sessions/a.jsonl`, "app/node_modules/x/index.js", "app/dist/main.js", "intentic/.git/index"])).toBe(false);
    });

    test("one carried path among them is a change", () => {
        expect(batchCarried(["app/node_modules/x/index.js", "app/src/main.ts"])).toBe(true);
    });

    test("a batch that names nothing is the watcher saying too many to name, which is a change", () => {
        expect(batchCarried([])).toBe(true);
    });
});

describe("createSyncChangeFeed", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test("a batch moves the generation once, however many paths it holds", () => {
        const feed = createSyncChangeFeed(undefined, "run");
        feed.batch(["a.ts", "b.ts", "c.ts"]);
        expect(feed.current()).toEqual({ epoch: "run", generation: 1, stateCopy: {} });
        feed.batch(["node_modules/x"]);
        expect(feed.current().generation).toBe(1);
    });

    test("answers at once for another run's epoch, an unknown generation, or one already behind", async () => {
        const feed = createSyncChangeFeed(undefined, "run");
        feed.batch(["a.ts"]);
        await expect(feed.next({ after: 1, epoch: "earlier-run" }, 25_000)).resolves.toMatchObject({ epoch: "run", generation: 1 });
        await expect(feed.next({ epoch: "run" }, 25_000)).resolves.toMatchObject({ epoch: "run", generation: 1 });
        await expect(feed.next({ after: 0, epoch: "run" }, 25_000)).resolves.toMatchObject({ epoch: "run", generation: 1 });
    });

    test("holds a caller that is up to date until a carried change, and every holder wakes on the one batch", async () => {
        const feed = createSyncChangeFeed(undefined, "run");
        let first: number | undefined;
        let second: number | undefined;
        void feed.next({ after: 0, epoch: "run" }, 25_000).then((answer) => (first = answer.generation));
        void feed.next({ after: 0, epoch: "run" }, 25_000).then((answer) => (second = answer.generation));
        feed.batch([`${STATE_DIR}/records/x.jsonl`]);
        await advanceTimersByTimeAsync(1000);
        expect(first).toBeUndefined();
        feed.batch(["src/a.ts"]);
        await advanceTimersByTimeAsync(0);
        expect([first, second]).toEqual([1, 1]);
    });

    test("answers the same generation once the hold runs out, and when the caller goes away", async () => {
        const feed = createSyncChangeFeed(undefined, "run");
        let held: number | undefined;
        void feed.next({ after: 0, epoch: "run" }, 25_000).then((answer) => (held = answer.generation));
        await advanceTimersByTimeAsync(24_999);
        expect(held).toBeUndefined();
        await advanceTimersByTimeAsync(1);
        expect(held).toBe(0);
        const gone = new AbortController();
        const pending = feed.next({ after: 0, epoch: "run" }, 25_000, gone.signal);
        gone.abort();
        await expect(pending).resolves.toMatchObject({ epoch: "run", generation: 0 });
    });

    test("what the state copy says wakes a device that hears of it, and no older one, and never moves the generation", async () => {
        const feed = createSyncChangeFeed(undefined, "run");
        const answers: Record<string, unknown> = {};
        void feed.next({ after: 0, epoch: "run", copy: "unsaid" }, 25_000).then((answer) => (answers["hears"] = answer));
        void feed.next({ after: 0, epoch: "run" }, 25_000).then((answer) => (answers["older"] = answer));
        feed.stateCopy({ wanted: true, run: 7 });
        await advanceTimersByTimeAsync(0);
        expect(answers).toEqual({ hears: { epoch: "run", generation: 0, stateCopy: { wanted: true, run: 7 } } });
    });

    test("a device that heard something else of the copy is answered at once, and one that heard the same is held", async () => {
        const feed = createSyncChangeFeed(undefined, "run");
        feed.stateCopy({ wanted: true });
        await expect(feed.next({ after: 0, epoch: "run", copy: "off" }, 25_000)).resolves.toMatchObject({ stateCopy: { wanted: true } });
        let held = true;
        void feed.next({ after: 0, epoch: "run", copy: "on" }, 25_000).then(() => (held = false));
        feed.stateCopy({ wanted: true });
        await advanceTimersByTimeAsync(24_999);
        expect(held).toBe(true);
        feed.stateCopy({ wanted: false });
        await advanceTimersByTimeAsync(0);
        expect(held).toBe(false);
    });
});
