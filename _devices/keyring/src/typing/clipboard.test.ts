import type { RunAnswer, RunRequest } from "../run.js";
import { type ClipboardTool, clearingClipboard, platformClipboardTool } from "./clipboard.js";

/* Copy's clear: after its time, only if the clipboard still holds what was copied, and only the latest copy's. The
   waits are handed out by the test, which lets each one end when it says. */

const ok = (stdout = ""): RunAnswer => ({ exitCode: 0, stdout, stderr: "", timedOut: false, missing: false, startError: undefined });

interface FakeTool extends ClipboardTool {
    held: string;
    readonly cleared: string[];
    writes: boolean;
}

const fakeTool = (): FakeTool => {
    const tool: FakeTool = {
        held: "",
        cleared: [],
        writes: true,
        write: (value) => {
            if (!tool.writes) {
                return Promise.resolve({ ok: false, reason: "wl-copy could not take the value onto the clipboard." });
            }
            tool.held = value;
            return Promise.resolve({ ok: true });
        },
        clearIf: (value) => {
            if (tool.held === value) {
                tool.cleared.push(value);
                tool.held = "";
            }
            return Promise.resolve();
        },
    };
    return tool;
};

// Each wait the clipboard asks for, ended by the test.
const handOutWaits = () => {
    const waits: { readonly ms: number; readonly end: () => void }[] = [];
    const wait = (ms: number): Promise<void> => new Promise((resolve) => waits.push({ ms, end: resolve }));
    const end = async (index: number): Promise<void> => {
        waits[index]?.end();
        // The clear runs on the wait's then: let it.
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { waits, wait, end };
};

describe("Copy's clipboard", () => {
    test("puts the value on, and takes it off once its time is up", async () => {
        const tool = fakeTool();
        const { waits, wait, end } = handOutWaits();
        expect(await clearingClipboard(tool, wait).copy("hunter2", 30)).toEqual({ ok: true });
        expect(tool.held).toBe("hunter2");
        expect(waits.map((one) => one.ms)).toEqual([30_000]);
        await end(0);
        expect(tool.cleared).toEqual(["hunter2"]);
    });

    test("leaves alone what the person copied since", async () => {
        const tool = fakeTool();
        const { wait, end } = handOutWaits();
        await clearingClipboard(tool, wait).copy("hunter2", 30);
        tool.held = "an address the person copied";
        await end(0);
        expect(tool.cleared).toEqual([]);
        expect(tool.held).toBe("an address the person copied");
    });

    test("copying the same value again restarts its time instead of the first clear cutting it short", async () => {
        const tool = fakeTool();
        const { wait, end } = handOutWaits();
        const clipboard = clearingClipboard(tool, wait);
        await clipboard.copy("hunter2", 30);
        await clipboard.copy("hunter2", 30);
        await end(0);
        expect(tool.held).toBe("hunter2");
        await end(1);
        expect(tool.cleared).toEqual(["hunter2"]);
    });

    test("a copy that did not land says why, and the earlier copy is still cleared on time", async () => {
        const tool = fakeTool();
        const { waits, wait, end } = handOutWaits();
        const clipboard = clearingClipboard(tool, wait);
        await clipboard.copy("hunter2", 30);
        tool.writes = false;
        expect(await clipboard.copy("other", 30)).toEqual({ ok: false, reason: "wl-copy could not take the value onto the clipboard." });
        expect(waits).toHaveLength(1);
        await end(0);
        expect(tool.cleared).toEqual(["hunter2"]);
    });
});

describe("the Wayland clipboard tool", () => {
    test("hands wl-copy the value on standard input, and clears only when wl-paste still reads it", async () => {
        const ran: RunRequest[] = [];
        let pasted = "hunter2";
        const tool = platformClipboardTool(
            (request) => {
                ran.push(request);
                return Promise.resolve(ok(request.command === "wl-paste" ? pasted : ""));
            },
            "linux",
            { WAYLAND_DISPLAY: "wayland-0", XDG_SESSION_TYPE: "wayland" },
        );
        expect(await tool.write("hunter2")).toEqual({ ok: true });
        expect(ran[0]).toMatchObject({ command: "wl-copy", args: [], input: "hunter2" });
        pasted = "something else";
        await tool.clearIf("hunter2");
        expect(ran.map((request) => request.command)).toEqual(["wl-copy", "wl-paste"]);
        pasted = "hunter2";
        await tool.clearIf("hunter2");
        expect(ran.at(-1)).toMatchObject({ command: "wl-copy", args: ["--clear"] });
        expect(ran.every((request) => !request.args.includes("hunter2"))).toBe(true);
    });
});
