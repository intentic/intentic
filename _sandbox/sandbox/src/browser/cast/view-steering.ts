import type { BrowserViewClientMessage } from "@intentic/sandbox-contract/browser-wire";
import type { BrowserContext, Page } from "playwright";
import { type Device, EmulateMessageSchema } from "./emulation.js";
import { stopLoading } from "../navigation/page-navigation.js";

// What a live view (live-view.ts) does with the browser as a program: addresses, history, new tabs, the device asked for
// and what the page has selected.

// The device an emulate asks for, undefined to take it off, or "invalid" for a frame of any other shape, which is dropped.
export const askedDevice = (message: BrowserViewClientMessage): Device | undefined | "invalid" => {
    const parsed = EmulateMessageSchema.safeParse(message);
    return parsed.success ? parsed.data.device : "invalid";
};

export type Steer = Extract<BrowserViewClientMessage, { type: "navigate" | "back" | "forward" | "reload" | "stop" }>;

const STEERS: ReadonlySet<string> = new Set<Steer["type"]>(["navigate", "back", "forward", "reload", "stop"]);
export const isSteer = (message: BrowserViewClientMessage): message is Steer => STEERS.has(message.type);

// Not awaited past the commit and never past an error: Chromium shows its own error page for a bad address, and a
// slow site must not hold the socket's handler.
export const steer = (page: Page | undefined, message: Steer): void => {
    if (page === undefined) {
        return;
    }
    const swallow = (): undefined => undefined;
    switch (message.type) {
        case "navigate":
            void page.goto(message.url, { waitUntil: "commit" }).catch(swallow);
            return;
        case "back":
            void page.goBack({ waitUntil: "commit" }).catch(swallow);
            return;
        case "forward":
            void page.goForward({ waitUntil: "commit" }).catch(swallow);
            return;
        case "reload":
            void page.reload({ waitUntil: "commit" }).catch(swallow);
            return;
        case "stop":
            void stopLoading(page).catch(swallow);
            return;
    }
};

// A tab the owner asked for, at the address they typed if any; undefined when the browser is gone.
export const openTab = async (context: BrowserContext, url: string | undefined): Promise<Page | undefined> => {
    // a browser closing as the tab is asked for opens none, which the caller is told as undefined.
    const page = await context.newPage().catch(() => undefined);
    if (page !== undefined && url !== undefined) {
        steer(page, { type: "navigate", url });
    }
    return page;
};

const frameSelection = (frame: ReturnType<Page["frames"]>[number]): Promise<string> =>
    frame
        .evaluate(() => {
            const active = document.activeElement;
            if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
                const { selectionStart: start, selectionEnd: end } = active;
                if (typeof start === "number" && typeof end === "number" && start !== end) {
                    return active.value.slice(start, end);
                }
            }
            return window.getSelection()?.toString() ?? "";
        })
        // a frame that detached mid-read has nothing selected; the next is asked.
        .catch(() => "");

// Selection may be in the focused input/textarea (invisible to window.getSelection()) or inside any frame, including an
// embedded sign-in iframe; first non-empty answer wins, a detached frame is skipped.
export const readSelection = async (page: Page): Promise<string> => {
    const [main, ...rest] = page.frames();
    if (main === undefined) {
        return "";
    }
    const primary = await frameSelection(main);
    if (primary !== "" || rest.length === 0) {
        return primary;
    }
    const others = await Promise.all(rest.map(frameSelection));
    return others.find((selected) => selected !== "") ?? "";
};
