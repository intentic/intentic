import { filesWritten, noteDownload, spanLabel, watchDownloads } from "./sync-progress.js";

// What git writes while it fetches (`--progress`), as it comes: several times a second, over one line.
const RECEIVED = "Receiving objects:  45% (155/345), 34.21 MiB | 1.54 MiB/s\r";

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

const watching = (...dirs: string[]) => {
    const said: string[] = [];
    return { said, stop: watchDownloads(dirs, (doing) => void said.push(doing)) };
};

test("a download is told once it has lasted, with how much came and how fast, and that it is over", () => {
    const { said, stop } = watching("/gits/root");
    const { heard, over } = noteDownload("/gits/root", "root");
    heard("remote: Counting objects: 100% (345/345), done.\n");
    heard("Receiving objects:   3% (11/345)\r");
    expect(said).toEqual([]);

    jest.advanceTimersByTime(2_000);
    heard(RECEIVED);
    expect(said).toEqual(["downloading root 45%, 34.2 MB so far at 1.5 MB/s"]);

    // Git's next words a moment later are not worth a redraw.
    jest.advanceTimersByTime(200);
    heard("Receiving objects:  46% (158/345), 34.60 MiB | 1.54 MiB/s\r");
    expect(said).toHaveLength(1);

    jest.advanceTimersByTime(3_000);
    heard("Receiving objects: 100% (345/345), 80.00 MiB | 2.00 MiB/s, done.\nResolving deltas:  30% (12/40)\r");
    expect(said.at(-1)).toBe("unpacking root 30%");

    expect(over()).toBe(80 * 1024 * 1024);
    expect(said.at(-1)).toBe("");
    stop();
    expect(said).toHaveLength(3);
});

test("several downloads are one line, the parts of one counted together", () => {
    const { said, stop } = watching("/gits/root", "/gits/engine", "/gits/idle");
    const root = noteDownload("/gits/root", "root");
    const engine = noteDownload("/gits/engine", "engine");
    // Another pull's, which this one does not wait for.
    const other = noteDownload("/gits/other", "other");
    jest.advanceTimersByTime(2_000);
    // The files of a first download come after its history, in a fetch of their own.
    root.heard("Receiving objects: 100% (9/9), 10.00 MiB | 5.00 MiB/s, done.\n");
    jest.advanceTimersByTime(2_000);
    root.heard("Receiving objects:  20% (1/5), 2.00 MiB | 1.00 MiB/s\r");
    engine.heard("Receiving objects:  50% (1/2), 4.00 MiB | 1.00 MiB/s\r");
    jest.advanceTimersByTime(2_000);
    other.heard(RECEIVED);
    expect(said.at(-1)).toBe("downloading root 20%, engine 50%, 16.0 MB so far at 2.0 MB/s");
    for (const { over } of [root, engine, other]) {
        over();
    }
    stop();
});

test("a pull that comes to a download under way hears of it, and one that stops watching hears no more", () => {
    const { heard, over } = noteDownload("/gits/root", "root");
    heard(RECEIVED);
    jest.advanceTimersByTime(5_000);
    const { said, stop } = watching("/gits/root");
    expect(said).toEqual(["downloading root 45%, 34.2 MB so far at 1.5 MB/s"]);
    stop();
    expect(said.at(-1)).toBe("");
    jest.advanceTimersByTime(5_000);
    heard(RECEIVED);
    over();
    expect(said).toHaveLength(2);
});

test("a checkout's progress is read off git's last word of it", () => {
    expect(filesWritten("Updating files:  12% (320/2670)\rUpdating files:  13% (348/2670)\r")).toBe(13);
    expect(filesWritten("Switched to and reset branch 'main'\n")).toBeUndefined();
});

test("a span keeps its tenths while they count", () => {
    expect([430, 9_940, 61_000, 960_000].map(spanLabel)).toEqual(["0.4s", "9.9s", "61s", "16m"]);
});
