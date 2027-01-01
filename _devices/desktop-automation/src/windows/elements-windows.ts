import { setTimeout as sleep } from "node:timers/promises";
import { parseElementJson, parseElementTreeJson } from "../parse.js";
import { DesktopError, type ElementAction, type ElementTree, type UiElement } from "../types.js";
import { psText } from "./powershell.js";
import { windowsHost } from "./windows-host.js";

/* A window's controls through UI Automation, the accessibility API every Windows toolkit answers (Win32, WPF,
   WinForms, UWP, Chromium and Electron once a client asks). Compiled once lazily inside the persistent PowerShell
   host (windows-host.ts), which keeps this package free of native modules while eliminating per-call powershell.exe
   and csc.exe compilation overhead.

   The tree is read with one cache request over the whole subtree: walking it node by node costs a cross-process
   round trip per node, which a browser window's thousands of nodes turn into a minute. An element is found again
   by its runtime id, which UI Automation keeps for as long as the element lives. */

// A big window's tree takes seconds to read; more than the usual budget, less than a model's patience.
const TREE_TIMEOUT_MS = 40_000;
// Nodes read before the walk stops. Enough for a settings dialog or an editor's chrome; a browser page's content
// past this is what the browser tools are for.
const MAX_NODES = 2_500;

const handle = (window: string | undefined): string => {
    if (window === undefined) {
        return "0";
    }
    if (!/^\d+$/.test(window)) {
        throw new DesktopError(`"${window}" is not a window id: take one from the window list.`);
    }
    return window;
};

const runtimeId = (id: string): string => {
    if (!/^-?\d+(\.-?\d+)*$/.test(id)) {
        throw new DesktopError(`"${id}" is not an element id this device handed out.`);
    }
    return id;
};

// Text for a helper's string parameter, as data (powershell.ts): a field's new value is whatever the agent chose.
const quoted = psText;

// Chromium and every Electron app build their accessibility tree only once a client asks for one, so the first read
// of such a window answers its title bar and little else; the same read a moment later answers the page. Measured on
// VS Code (2026-10-05): 14 elements, then 1330.
const CHROMIUM_WINDOW = /"class":"Chrome_WidgetWin_/;
const BARE_TREE = 40;
const CHROMIUM_WAKE_MS = 400;

const readTree = async (window: string | undefined): Promise<string> =>
    (await windowsHost().callText({ op: "uia_tree", hwnd: Number(handle(window)), max: MAX_NODES }, TREE_TIMEOUT_MS)).trim();

export const actScript = (window: string, id: string, action: ElementAction, value?: string): string =>
    `[IntenticUia]::Act(${handle(window)}, ${quoted(runtimeId(id))}, ${quoted(action)}, ${quoted(value ?? "")})`;

export const windowsElements = {
    elements: async (window?: string): Promise<ElementTree> => {
        const first = await readTree(window);
        const tree = parseElementTreeJson(first);
        if (!CHROMIUM_WINDOW.test(first) || tree.elements.length > BARE_TREE) {
            return tree;
        }
        await sleep(CHROMIUM_WAKE_MS);
        const again = parseElementTreeJson(await readTree(tree.window.id));
        return again.elements.length > tree.elements.length ? again : tree;
    },

    element: async (window: string, id: string): Promise<UiElement | undefined> => {
        const answer = (await windowsHost().callText({ op: "uia_find", hwnd: Number(handle(window)), rid: runtimeId(id) })).trim();
        return answer === "" ? undefined : parseElementJson(answer);
    },

    elementAct: async (window: string, id: string, action: ElementAction, value?: string): Promise<void> => {
        const answer = (
            await windowsHost().callText({
                op: "uia_act",
                hwnd: Number(handle(window)),
                rid: runtimeId(id),
                action,
                value: value ?? "",
            })
        ).trim();
        if (answer === "ok") {
            return;
        }
        if (answer === "gone") {
            throw new DesktopError(`Element ${id} is no longer in that window. List the elements again.`);
        }
        if (answer === "pending") {
            throw new DesktopError(
                `Asked element ${id} to ${action.replace("_", " ")}, and the application has not answered after 4s: it has probably opened a dialog. Take a screenshot to see.`,
            );
        }
        throw new DesktopError(
            answer.startsWith("failed: unsupported")
                ? `Element ${id} does not support ${action.replace("_", " ")}.`
                : `Could not ${action.replace("_", " ")} element ${id}: ${answer.replace(/^failed: /, "")}`,
        );
    },
};
