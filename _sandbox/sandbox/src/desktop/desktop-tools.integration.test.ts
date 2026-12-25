import { existsSync } from "node:fs";
import { pollUntil } from "@intentic/base/async";
import { requires } from "@intentic/testing/requires";
import { z } from "zod";
import { releaseDisplay } from "../browser/cast/display.js";
import { ownDisplays } from "../browser/cast/own-displays.testing.js";
import { DESKTOP_KEY, desktopAvailable } from "./agent-desktop.js";
import type { TurnLease } from "../agent/tools/turn-mounts.js";
import { desktopRouter, desktopServersOf } from "./desktop-tools.js";

/* The sandbox's own desktop through its MCP router, the way the daemon's door calls it: a real Xvfb, a real capture
   and real input. Needs the browser pack's Xvfb, ffmpeg and xdotool. */

const x11 = requires(desktopAvailable(), "the browser pack's Xvfb, ffmpeg and xdotool", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

// What a tool call answers, read the way a runtime reads it.
const CallResultSchema = z.object({
    content: z.array(z.object({ type: z.string(), text: z.string().optional(), data: z.string().optional() })),
    isError: z.boolean(),
});

type CallResult = z.infer<typeof CallResultSchema>;

const router = desktopRouter();
let id = 0;
const call = async (name: string, args: Record<string, string | number | readonly number[]> = {}): Promise<CallResult> => {
    id += 1;
    const answer = await router.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    return CallResultSchema.parse(answer?.result);
};

const text = (result: CallResult): string => result.content.flatMap((part) => (part.text === undefined ? [] : [part.text])).join("\n");

ownDisplays();

afterAll(() => {
    releaseDisplay(DESKTOP_KEY);
});

describe.skipIf(!x11.runs)(x11.title("the sandbox's desktop"), () => {
    test("a screenshot is the whole 1280×800 desktop, unshrunk, with an id and the display to start programs on", async () => {
        const shot = await call("screenshot");
        expect(shot.isError).toBe(false);
        expect(text(shot)).toMatch(/^Screenshot \S+: 1280×800, the whole desktop\. .*X display :\d+/s);
        expect(shot.content.find((part) => part.type === "image")?.data?.length ?? 0).toBeGreaterThan(100);
    });

    test("an action is read in the latest screenshot, and an unchanged screen is said rather than sent again", async () => {
        let frame = "";
        let moved = "";
        // The window manager may still be drawing the desktop it came up on: made again on a fresh screenshot until it has done.
        await pollUntil(
            async () => {
                frame = /^Screenshot (\S+):/.exec(text(await call("screenshot")))?.[1] ?? "";
                moved = text(await call("input", { action: "mouse_move", coordinate: [100, 100], frame }));
                return moved.includes("did not change");
            },
            { intervalMs: 100, timeoutMs: 15_000 },
        );
        expect(moved).toMatch(/^mouse move at \(100, 100\)\. The screen did not change/);
        const outside = await call("input", { action: "left_click", coordinate: [1280, 10], frame });
        expect(outside.isError).toBe(true);
        expect(text(outside)).toMatch(/outside screenshot/);
        // The desktop's window manager starting on a loaded machine, up to 15s of it waited for above.
    }, 30_000);

    test.skipIf(!existsSync("/usr/bin/wmctrl") || !existsSync("/usr/bin/xmessage"))("a program started on it is listed as a window", async () => {
        expect((await call("open", { command: "xmessage -center listed" })).isError).toBe(false);
        expect(await pollUntil(async () => /\[\S+\] Xmessage, xmessage/.test(text(await call("list_windows"))), { intervalMs: 100, timeoutMs: 20_000 })).toBe(true);
        // A program and a window manager starting on a loaded machine.
    }, 30_000);
});

// `open` starts any program with any arguments, and typing into a window it started is a shell: the desktop is a shell
// by another name, so a role whose `shell` shelf is shut must not be handed it because its `browser` shelf is open.
// (`sh -c touch${IFS}/tmp/x` through `open` ran, measured with the role-less desktop tool.)
describe.skipIf(!x11.runs)(x11.title("who is handed the sandbox's desktop"), () => {
    test.each<{ browser: boolean; shell: boolean; handed: string[] }>([
        { browser: true, shell: true, handed: ["desktop"] },
        { browser: true, shell: false, handed: [] },
        { browser: false, shell: true, handed: [] },
    ])("a role with browser $browser and shell $shell is handed $handed", ({ handed, ...powers }) => {
        const opened: string[] = [];
        const lease = {
            open: (mount: { readonly name: string }) => {
                opened.push(mount.name);
                return { name: mount.name };
            },
        } as unknown as Pick<TurnLease, "open">;
        desktopServersOf(lease, powers);
        expect(opened).toEqual(handed);
    });
});
