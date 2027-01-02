import { errorMessage } from "@intentic/base/errors";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { DesktopError, ElementRefs, FrameLog } from "@intentic/desktop-automation";
import { screenTools } from "@intentic/desktop-automation/screen-tools";
import { createMcpServer, type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import type { AgentTool } from "../agent/tools/agent-tools.js";
import type { InProcessServer, RpcMessage, TurnLease } from "../agent/tools/turn-mounts.js";
import { type AgentDesktop, agentDesktop, assertAgentMayDrive, DESKTOP_KEY, DESKTOP_SIZE, DesktopHeldError, desktopAvailable } from "./agent-desktop.js";
import { castdSettled } from "./desktop-media.js";
import { onScreenGuidance, SCREEN_SOCKET } from "./on-screen.js";

/* The `desktop` tools: the sandbox's own virtual desktop (agent-desktop.ts), driven the way a connected machine is
   (screenshot, then a mouse or keyboard action read in that screenshot's pixels, or on a control named by its ref)
   through the same tools (@intentic/desktop-automation's screen-tools.ts). A window's controls are read over
   AT-SPI by cua-driver where the browser pack installed it; without it the element tools say so and coordinates still
   work. Mounted on a turn's lease at the daemon's MCP door like the browser routers, so every runtime reaches it. One
   desktop for the sandbox, so one record of what was shown on it. */

export const DESKTOP_SERVER = "desktop";

// What the tools drive and remember: the desktop, every screenshot's frame, and the refs of the newest element listing
// or marked screenshot. One for the sandbox, kept across turns; a test hands in its own.
export interface DesktopSeat {
    readonly desk: () => Promise<AgentDesktop>;
    readonly frames: FrameLog;
    readonly refs: ElementRefs;
}

const SANDBOX_SEAT: DesktopSeat = { desk: agentDesktop, frames: new FrameLog(), refs: new ElementRefs() };

const where = async (desk: AgentDesktop): Promise<string> =>
    `This is the sandbox's own desktop, X display ${desk.display.name}: start a GUI program on it from your shell with \`${desk.shellPrefix} <command> &\`, or with \`open\`.${await onScreenGuidance()}`;

// The screen tools over this desktop. A look is never refused, since it changes nothing; everything else is, while the owner
// is driving the desktop from their view.
const screenOf = ({ desk, frames, refs }: DesktopSeat) =>
    screenTools<undefined>(
        {
            open: async () => {
                const opened = await desk();
                return { screen: opened.screen, note: await where(opened) };
            },
            frames,
            refs,
            pointerTool: "input",
            place: "the sandbox's desktop",
            displays: false,
            readsClipboard: true,
            // Timed on castd's pixels where the desktop is watched on the media path, else on digests of screenshots.
            settled: async () => await castdSettled(DESKTOP_KEY),
        },
        { drive: (_ctx, use) => (use === "wait" ? undefined : assertAgentMayDrive()) },
    );

const toolsFor = (seat: DesktopSeat): readonly McpTool<undefined>[] => {
    const screen = screenOf(seat);
    return [
        tool({
            name: "screenshot",
            description: `See the sandbox's own desktop (${DESKTOP_SIZE.width}×${DESKTOP_SIZE.height}), a virtual screen for programs that have a window and no other way in: an app you are building, a GUI tool, an installer. It starts the first time you use it. Each screenshot has an id; coordinates you send to input are read in the latest one. Pass \`window\` or \`region\` to look closer at one part. To click a control, prefer its ref over its pixels: \`marks: true\` numbers the window's controls on the image with a legend of refs, worth it whenever what to click is unclear in a plain screenshot. For web pages use the browser tools instead: they act on named elements.`,
            effect: "read",
            ...screen.screenshot,
        }),
        tool({
            name: "list_windows",
            description:
                "Every window open on the sandbox's desktop: its program, title, place and which one has the keyboard. Places are pixels in the latest screenshot. Pass an id to ui_elements or to screenshot (with marks) to name its controls.",
            effect: "read",
            ...screen.list_windows,
        }),
        tool({
            name: "ui_elements",
            description:
                "The controls of a window on the sandbox's desktop, read from its accessibility tree (AT-SPI, through cua-driver): each button, field, checkbox, menu item and link with its role, name, value and a ref like kd12. Clicking by ref (input with `element`) is exact where a coordinate read off a screenshot is a guess, and ui_act works without moving the mouse, so reach for these first. Defaults to the focused window. Big windows list their first controls; pass `query` to find one by name or value. A program that publishes no accessibility tree lists nothing, and without cua-driver this is refused, saying so: use screenshot coordinates there.",
            effect: "read",
            ...screen.ui_elements,
        }),
        tool({
            name: "ui_act",
            description:
                "Act on an element from ui_elements or a marked screenshot without the pointer: invoke (press a button, follow a link), set_value (replace a field's text), toggle (a checkbox), expand/collapse (a menu, tree item or combo box), select (a list or tab item), or focus. An element offers only the actions ui_elements lists beside it. Answers with a fresh screenshot of the same part of the screen, or says it did not change. Refused while the owner is driving the desktop from their view.",
            effect: "write",
            ...screen.ui_act,
        }),
        tool({
            name: "input",
            description:
                "Use the sandbox desktop's mouse and keyboard: click (twice, three times, with keys held, or held down for `ms`), type into the focused window, press a key combination, scroll, drag. One call can do several steps in a row (`next`). It has no touch screen: tap, swipe and pinch are refused. Coordinates are PIXELS IN THE LATEST SCREENSHOT (take one first) and its id goes in `frame`, so a click read off an older one is refused rather than landing where the screen used to be. Better still, point at a control by its ref from ui_elements or a marked screenshot (`element`), which needs no coordinate at all. Every action answers once the screen has reacted: with a fresh screenshot of the same part of the screen, with the part of it that changed where that is small, or saying that it did not change. For what takes longer, `wait` with `until` ends when the screen changes, or is still. Refused while the owner is driving the desktop from their view.",
            effect: "write",
            ...screen.pointer,
        }),
        tool({
            name: "focus_window",
            description: "Bring a window on the sandbox's desktop to the front and give it the keyboard, by its id from list_windows. Typing goes to the focused window, never to where the pointer is.",
            effect: "write",
            ...screen.focus_window,
        }),
        tool({
            name: "open",
            description:
                "Start a program on the sandbox's desktop: a command and its arguments, not a shell line (no pipes, no &&). For anything more, run it from your own shell with the DISPLAY and DBUS_SESSION_BUS_ADDRESS a screenshot names. Give it a moment, then list the windows or take a screenshot.",
            effect: "write",
            input: z.object({ command: z.string().min(1).describe(`The program and its arguments, e.g. "xterm" or "${WORKSPACE_ROOT}/app/dist/app --dev".`) }),
            run: async ({ command }) => {
                assertAgentMayDrive();
                const desk = await seat.desk();
                await desk.screen.launch(command);
                return textResult(`Started ${command} on ${desk.display.name}. Give it a moment, then take a screenshot or list the windows to see it.`);
            },
        }),
        tool({
            name: "clipboard",
            description: "Read or replace the clipboard of the sandbox's desktop: the reliable way to get text in or out of a program there.",
            effect: "write",
            ...screen.clipboard,
        }),
    ];
};

const desktopMessageHandler = (screenNote: string, seat: DesktopSeat) => createMcpServer<undefined>({
    serverInfo: () => ({ name: DESKTOP_SERVER, version: "1" }),
    tools: toolsFor(seat).map((entry) => entry.name === "screenshot" ? { ...entry, description: entry.description + screenNote } : entry),
    noSuchTool: (name) => `The sandbox's desktop has no tool called "${name}".`,
    refused: (error) => error instanceof DesktopHeldError,
    // Where a program the desktop is missing comes from in a sandbox: not `apt install` by hand, which the next rebuild
    // forgets, but the browser pack.
    errorMessage: (error) =>
        error instanceof DesktopError && error.install !== undefined
            ? `${error.message} The sandbox's browser pack installs what the desktop needs; it arrives with the sandbox's next rebuild.`
            : errorMessage(error),
    // Nothing to audit to: the turn's own transcript is this desktop's record.
    audit: () => {},
});

// The in-process server a turn's lease mounts; nothing to close, since the desktop outlives every turn.
export const desktopRouter = (screenSocket: string = SCREEN_SOCKET, seat: DesktopSeat = SANDBOX_SEAT): InProcessServer => {
    // A router is mounted for each turn, so its tool description notices a newly available host display.
    let handler: Promise<ReturnType<typeof desktopMessageHandler>> | undefined;
    return {
        handle: async (message: RpcMessage) => {
            handler ??= onScreenGuidance(screenSocket).then((note) => desktopMessageHandler(note, seat));
            const answer = await (await handler)(message, undefined);
            // SAFETY: createMcpServer answers a JSON-RPC 2.0 object ({ jsonrpc, id, result | error }) or nothing for a
            // notification, which is the shape RpcMessage names.
            return answer as RpcMessage | undefined;
        },
        close: () => {},
    };
};

// A turn's `desktop` mount: offered where the sandbox has a display to give it and the role holds both the browser
// shelf and the shell shelf. The browser shelf is the power to put a program on a screen under the agent's hands; the
// shell shelf is the power to run programs at all, and `open` runs any program with any arguments, and typing into a
// window it started is a shell by another name. A role with a browser and no shell must not get one through here.
export const desktopServersOf = (lease: Pick<TurnLease, "open">, powers: { readonly browser: boolean; readonly shell: boolean }): AgentTool[] =>
    powers.browser && powers.shell && desktopAvailable() ? [lease.open({ name: DESKTOP_SERVER, target: { kind: "browser", router: desktopRouter() } })] : [];
