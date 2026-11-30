import { errorMessage } from "@intentic/base/errors";
import { WORKSPACE_ROOT } from "@intentic/constants";
import {
    DesktopError,
    describeInput,
    describeShot,
    ElementRefs,
    FrameLog,
    frameName,
    pointingFor,
    regionFor,
    reshoot,
    type ScreenshotTarget,
    settle,
    shoot,
    type Shot,
    toImage,
    viewFrame,
    perform,
} from "@intentic/desktop-automation";
import { actOnElement, listElements } from "@intentic/desktop-automation/elements";
import { markedShot } from "@intentic/desktop-automation/marks";
import { createMcpServer, type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import type { AgentTool } from "../agent/tools/agent-tools.js";
import type { InProcessServer, RpcMessage, TurnLease } from "../agent/tools/turn-mounts.js";
import { type AgentDesktop, agentDesktop, assertAgentMayDrive, DESKTOP_KEY, DESKTOP_SIZE, DesktopHeldError, desktopAvailable } from "./agent-desktop.js";
import { castdSettled } from "./desktop-media.js";
import { onScreenGuidance, SCREEN_SOCKET } from "./on-screen.js";

/* The `desktop` tools: the sandbox's own virtual desktop (agent-desktop.ts), driven the way a connected machine is
   (screenshot, then a mouse or keyboard action read in that screenshot's pixels, or on a control named by its ref)
   through the same frame, pointing and element code (@intentic/desktop-automation). A window's controls are read over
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

// The tool that clicks an element by its ref here, as a listing and a legend name it.
const WORDS = { pointerTool: "input" } as const;

// How many identical confirming screenshots in a row come back as a sentence before the pixels are sent again.
const MAX_UNCHANGED = 2;

// What a tool call answers with, as the contract's server builder takes it.
type ToolAnswer = Awaited<ReturnType<McpTool<undefined>["call"]>>;

const where = (desk: AgentDesktop): string =>
    `This is the sandbox's own desktop, X display ${desk.display.name}: start a GUI program on it from your shell with \`${desk.shellPrefix} <command> &\`, or with \`open\`.${onScreenGuidance()}`;

// A screenshot as the agent receives it: what it shows and how to read it, a marked one's legend, then the image.
const shotContent = (seat: DesktopSeat, shot: Shot, what: string, desk: AgentDesktop, legend?: string): unknown[] => {
    seat.frames.sent();
    return [
        { type: "text", text: `${describeShot(shot, what)} ${where(desk)}${legend === undefined ? "" : `\n${legend}`}` },
        { type: "image", data: shot.png.toString("base64"), mimeType: "image/png" },
    ];
};

// An action's answer: what it did, then the same part of the screen as the latest screenshot, or a sentence when not
// one pixel of it changed.
const confirmingLook = async (seat: DesktopSeat, said: string, desk: AgentDesktop): Promise<ToolAnswer> => {
    // Timed on castd's pixels where the desktop is watched on the media path, else on digests of screenshots.
    if (!(await castdSettled(DESKTOP_KEY))) {
        await settle(desk.screen, seat.frames);
    }
    const shot = await reshoot(desk.screen, seat.frames);
    if (shot.unchanged && seat.frames.unchangedStreak() <= MAX_UNCHANGED) {
        return textResult(
            `${said} The screen did not change: screenshot ${shot.frame.id} is still exactly what it shows, so its coordinates still hold. If something should have happened, it did not.`,
        );
    }
    return { content: [{ type: "text", text: said }, ...shotContent(seat, shot, "the same part of the screen as before", desk)], isError: false };
};

const point = z.tuple([z.number(), z.number()]);
const required = z.string().min(1);

// Which part of the screen a screenshot call names.
const screenshotTarget = (window: string | undefined, region: readonly [number, number, number, number] | undefined): ScreenshotTarget =>
    window !== undefined
        ? { kind: "window", id: window }
        : region !== undefined
          ? { kind: "region", rect: { x: region[0], y: region[1], width: region[2], height: region[3] } }
          : { kind: "desktop" };

// Looking: the screen, and the windows on it. Never refused, since a look changes nothing.
const lookTools = (seat: DesktopSeat): readonly McpTool<undefined>[] => [
    tool({
        name: "screenshot",
        description: `See the sandbox's own desktop (${DESKTOP_SIZE.width}×${DESKTOP_SIZE.height}), a virtual screen for programs that have a window and no other way in: an app you are building, a GUI tool, an installer. It starts the first time you use it. Each screenshot has an id; coordinates you send to input are read in the latest one. Pass \`window\` or \`region\` to look closer at one part. To click a control, prefer its ref over its pixels: \`marks: true\` numbers the window's controls on the image with a legend of refs, worth it whenever what to click is unclear in a plain screenshot. For web pages use the browser tools instead: they act on named elements.`,
        effect: "read",
        input: z
            .object({
                window: required.optional().describe("One window, by its id from list_windows."),
                region: z
                    .tuple([z.number(), z.number(), z.number().positive(), z.number().positive()])
                    .optional()
                    .describe("[x, y, width, height] in pixels of the latest screenshot: zoom in on that part of it."),
                marks: z
                    .boolean()
                    .optional()
                    .describe(
                        "Draw a numbered box on each control of the window (`window`, or the focused one) and list `[n] role \"name\" ref=…` for each: refs that input (`element`) and ui_act take.",
                    ),
            })
            .refine((args) => args.window === undefined || args.region === undefined, { error: "Pass window or region, not both." }),
        run: async ({ window, region, marks }) => {
            const desk = await seat.desk();
            const target = screenshotTarget(window, region);
            const { region: area, what } = await regionFor(desk.screen, seat.frames, target);
            if (marks === true) {
                const marked = await markedShot(desk.screen, seat.frames, seat.refs, target, area, WORDS);
                return { content: shotContent(seat, marked.shot, what, desk, marked.legend), isError: false };
            }
            return { content: shotContent(seat, await shoot(desk.screen, seat.frames, area), what, desk), isError: false };
        },
    }),
    tool({
        name: "list_windows",
        description:
            "Every window open on the sandbox's desktop: its program, title, place and which one has the keyboard. Places are pixels in the latest screenshot. Pass an id to ui_elements or to screenshot (with marks) to name its controls.",
        effect: "read",
        input: z.object({}),
        run: async () => {
            const desk = await seat.desk();
            const windows = await desk.screen.windows();
            if (windows.length === 0) {
                return textResult(`No windows are open on the sandbox's desktop. ${where(desk)}`);
            }
            const frame = await viewFrame(desk.screen, seat.frames);
            const rows = windows.map((window) => {
                const at = toImage(frame, window.bounds);
                return `${window.focused ? "* " : "  "}[${window.id}] ${window.app}, ${window.title}  (${at.width}×${at.height} at ${at.x},${at.y})`;
            });
            return textResult(
                [`${windows.length} window${windows.length === 1 ? "" : "s"} (* = focused), placed in ${frameName(frame)}. Pass an id to focus_window or screenshot.`, ...rows].join("\n"),
            );
        },
    }),
];

// A window's controls by name, read and acted on through its accessibility tree.
const elementTools = (seat: DesktopSeat): readonly McpTool<undefined>[] => [
    tool({
        name: "ui_elements",
        description:
            "The controls of a window on the sandbox's desktop, read from its accessibility tree (AT-SPI, through cua-driver): each button, field, checkbox, menu item and link with its role, name, value and a ref like kd12. Clicking by ref (input with `element`) is exact where a coordinate read off a screenshot is a guess, and ui_act works without moving the mouse, so reach for these first. Defaults to the focused window. Big windows list their first controls; pass `query` to find one by name or value. A program that publishes no accessibility tree lists nothing, and without cua-driver this is refused, saying so: use screenshot coordinates there.",
        effect: "read",
        input: z.object({
            window: required.optional().describe("The window's id from list_windows. Default: the one with the keyboard."),
            query: required.optional().describe("Only elements whose role, name or value contains this (case-insensitive), labels included."),
        }),
        run: async ({ window, query }) => {
            const desk = await seat.desk();
            return textResult(await listElements(desk.screen, { window, query }, seat.refs, seat.frames, WORDS));
        },
    }),
    tool({
        name: "ui_act",
        description:
            "Act on an element from ui_elements or a marked screenshot without the pointer: invoke (press a button, follow a link), set_value (replace a field's text), toggle (a checkbox), expand/collapse (a menu, tree item or combo box), select (a list or tab item), or focus. An element offers only the actions ui_elements lists beside it. Answers with a fresh screenshot of the same part of the screen, or says it did not change. Refused while the owner is driving the desktop from their view.",
        effect: "write",
        input: z.object({
            element: required.describe("The element's ref from the latest ui_elements or marked screenshot, like kd12."),
            action: z.enum(["invoke", "set_value", "toggle", "expand", "collapse", "select", "focus"]),
            value: z.string().optional().describe("The text set_value writes; required for set_value."),
        }),
        run: async ({ element, action, value }) => {
            assertAgentMayDrive();
            const desk = await seat.desk();
            return await confirmingLook(seat, await actOnElement(desk.screen, { element, action, value }, seat.refs), desk);
        },
    }),
];

// The desktop's hands: its pointer and keyboard, its windows' focus, the programs started on it, its clipboard.
const handTools = (seat: DesktopSeat): readonly McpTool<undefined>[] => [
    tool({
        name: "input",
        description:
            "Use the sandbox desktop's mouse and keyboard: click, type into the focused window, press a key combination, scroll, drag. Coordinates are PIXELS IN THE LATEST SCREENSHOT (take one first) and its id goes in `frame`, so a click read off an older one is refused rather than landing where the screen used to be. Better still, point at a control by its ref from ui_elements or a marked screenshot (`element`), which needs no coordinate at all. Every action answers with a fresh screenshot of the same part of the screen, or says the screen did not change. Refused while the owner is driving the desktop from their view.",
        effect: "write",
        input: z.object({
            action: z.enum(["mouse_move", "left_click", "right_click", "middle_click", "double_click", "left_click_drag", "type", "key", "scroll", "wait"]),
            coordinate: point.optional().describe("[x, y] in pixels of the latest screenshot; every pointer action needs this or `element`."),
            element: required
                .optional()
                .describe("An element ref from ui_elements or a marked screenshot, pointed at instead of a coordinate: exact, wherever the element now is."),
            frame: required.optional().describe("The id of the screenshot the coordinate was read off."),
            to: point.optional().describe("[x, y] the drag ends at (left_click_drag)."),
            text: z.string().optional().describe('The text to type, or the key combination to press: "Return", "ctrl+c", "alt+Tab".'),
            direction: z.enum(["up", "down", "left", "right"]).optional().describe("Scroll direction. Default down."),
            amount: z.number().optional().describe("Wheel notches to scroll. Default 3."),
            ms: z.number().optional().describe('How long to wait (action "wait"). Default 400, maximum 10000.'),
        }),
        run: async ({ frame, ...input }) => {
            if (input.action !== "wait") {
                assertAgentMayDrive();
            }
            const desk = await seat.desk();
            await perform(desk.screen, input, pointingFor(desk.screen, seat.frames, frame, seat.refs));
            return await confirmingLook(seat, describeInput(input), desk);
        },
    }),
    tool({
        name: "focus_window",
        description: "Bring a window on the sandbox's desktop to the front and give it the keyboard, by its id from list_windows. Typing goes to the focused window, never to where the pointer is.",
        effect: "write",
        input: z.object({ id: required }),
        run: async ({ id }) => {
            assertAgentMayDrive();
            const desk = await seat.desk();
            await desk.screen.focusWindow(id);
            // allow(silent-catch): a listing that fails after the focus landed leaves the answer naming the window by its id
            const focused = (await desk.screen.windows().catch(() => [])).find((window) => window.focused);
            return textResult(focused === undefined ? `Asked the desktop to focus window ${id}.` : `Focused: ${focused.app}, ${focused.title}. Typing now goes here.`);
        },
    }),
    tool({
        name: "open",
        description:
            "Start a program on the sandbox's desktop: a command and its arguments, not a shell line (no pipes, no &&). For anything more, run it from your own shell with the DISPLAY and DBUS_SESSION_BUS_ADDRESS a screenshot names. Give it a moment, then list the windows or take a screenshot.",
        effect: "write",
        input: z.object({ command: required.describe(`The program and its arguments, e.g. "xterm" or "${WORKSPACE_ROOT}/app/dist/app --dev".`) }),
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
        input: z
            .object({ action: z.enum(["read", "write"]), text: z.string().min(1).optional().describe("The text to put on the clipboard (write).") })
            .refine((args) => args.action !== "write" || args.text !== undefined, { error: `"text" is what a write puts on the clipboard.`, path: ["text"] }),
        run: async ({ action, text }) => {
            const desk = await seat.desk();
            if (action === "write" && text !== undefined) {
                assertAgentMayDrive();
                await desk.screen.writeClipboard(text);
                return textResult(`Put ${text.length} characters on the desktop's clipboard.`);
            }
            const held = await desk.screen.readClipboard();
            return textResult(held === "" ? "The clipboard is empty." : held);
        },
    }),
];

const toolsFor = (seat: DesktopSeat): readonly McpTool<undefined>[] => [...lookTools(seat), ...elementTools(seat), ...handTools(seat)];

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
    const handleDesktopMessage = desktopMessageHandler(onScreenGuidance(screenSocket), seat);
    return {
        handle: async (message: RpcMessage) => {
            const answer = await handleDesktopMessage(message, undefined);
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
