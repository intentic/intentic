import type { FileInstalling } from "../source.js";
import { AfterRestart, createWindowsSupport, type WindowsSupportSteps } from "./windows-support.js";

// What one press adds, in its order: the extension, Wine into the running container, then its answer; and what is said
// where only a restart puts Wine in.

const support = (start: { extension: "on" | "off" | "missing"; wine: boolean; live?: boolean; bringsWine?: boolean; failure?: string; answersAfter?: number }) => {
    const calls: string[] = [];
    const held = { ...start };
    let asked = 0;
    const steps: WindowsSupportSteps = {
        extension: async () => held.extension,
        addExtension: async () => {
            calls.push("extension");
            held.extension = "on";
        },
        wine: async () => held.wine,
        live: async () => held.live ?? true,
        putIn: async () => {
            calls.push("put in");
            held.wine = held.bringsWine ?? true;
            return held.failure;
        },
        restart: async (askedBy) => {
            calls.push(`restart for ${String(askedBy)}`);
            return true;
        },
        answers: async () => (asked += 1) > (held.answersAfter ?? 0),
        wait: async () => undefined,
    };
    const said: (string | undefined)[] = [];
    const add = (signal = new AbortController().signal) =>
        createWindowsSupport(steps).add({ say: ({ detail }: Parameters<FileInstalling["say"]>[0]) => said.push(detail), signal, askedBy: "ada@example.com" });
    return { ...createWindowsSupport(steps), add, calls, said };
};

test("only a Windows installer needs it, and says what it takes", async () => {
    expect(await support({ extension: "missing", wine: false }).needed(".deb")).toBeUndefined();
    expect(await support({ extension: "on", wine: true }).needed(".exe")).toBeUndefined();
    expect(await support({ extension: "missing", wine: false }).needed(".exe")).toEqual({ what: "windows", bytes: 2_684_354_560, restarts: false });
    expect(await support({ extension: "missing", wine: false, live: false }).needed(".msi")).toMatchObject({ restarts: true });
    // Wine is in the image already: the extension is a few kilobytes and restarts nothing.
    expect(await support({ extension: "off", wine: true }).needed(".exe")).toEqual({ what: "windows", restarts: false });
});

test("one press adds the extension and Wine, and is over once the extension answers", async () => {
    const all = support({ extension: "missing", wine: false, answersAfter: 3 });
    await all.add();
    expect(all.calls).toEqual(["extension", "put in"]);
    expect(all.said).toEqual(["Adding Windows support", "Downloading Windows support", "Starting Windows support"]);
    const switchedOff = support({ extension: "off", wine: true });
    await switchedOff.add();
    expect(switchedOff.calls).toEqual(["extension"]);
});

test("where only a restart puts it in, the restart is asked for and the install waits for it", async () => {
    const hosted = support({ extension: "on", wine: false, bringsWine: false });
    const thrown = await hosted.add().then(
        () => undefined,
        (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(AfterRestart);
    expect((thrown as AfterRestart).byItself).toBe(true);
    expect(hosted.calls).toEqual(["put in", "restart for ada@example.com"]);
});

test("what went wrong is said, and a cancel in between stops it", async () => {
    await expect(support({ extension: "on", wine: false, bringsWine: false, failure: "no space left" }).add()).rejects.toThrow("Windows support could not be added: no space left");
    await expect(support({ extension: "on", wine: true, answersAfter: 1_000 }).add()).rejects.toThrow("does not answer yet");
    const stopped = support({ extension: "missing", wine: false });
    await expect(stopped.add(AbortSignal.abort())).rejects.toThrow();
    expect(stopped.calls).toEqual(["extension"]);
});

test("after a restart it is ready only with Wine there and the extension answering", async () => {
    expect(await support({ extension: "on", wine: true, answersAfter: 2 }).ready()).toBe(true);
    expect(await support({ extension: "on", wine: false }).ready()).toBe(false);
    expect(await support({ extension: "missing", wine: true }).ready()).toBe(false);
});
