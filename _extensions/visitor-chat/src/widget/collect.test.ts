import "@intentic/testing/dom";
import type { WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { VisitorChatElement } from "./element.js";
import { storeSpoke } from "./identity.js";

const config: WebchatPublicConfig = {
    automationId: "collect-test", title: "Ask", greeting: "", accent: "#e47100", position: "bottom-right",
    access: "public", requireName: false, antiBot: "off", aiDisclosure: false,
};

// The page's visibility, as the test sets it.
let visibility: DocumentVisibilityState = "visible";
const setVisibility = (next: DocumentVisibilityState): void => {
    visibility = next;
    document.dispatchEvent(new Event("visibilitychange"));
};

let asked: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
    jest.useFakeTimers();
    asked = [];
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    // A thread that spoke before, so the widget has replies to collect.
    storeSpoke("collect-test");
    // SAFETY: the widget calls fetch with one URL and reads only the JSON body; the stand-in answers exactly that.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        asked.push(String(input));
        return Response.json({ replies: [], cursor: 0 });
    }) as typeof fetch;
});

afterEach(() => {
    document.querySelector("collect-test-chat")?.remove();
    globalThis.fetch = realFetch;
    localStorage.clear();
    jest.useRealTimers();
});

const mount = async (): Promise<void> => {
    if (customElements.get("collect-test-chat") === undefined) {
        customElements.define("collect-test-chat", VisitorChatElement);
    }
    // SAFETY: the tag was defined as VisitorChatElement just above.
    const element = document.createElement("collect-test-chat") as VisitorChatElement;
    element.configure(config, { base: "https://example.invalid", automationId: "collect-test" });
    document.body.append(element);
    await Promise.resolve();
    await Promise.resolve();
};

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve();
    }
};

// Replies written after the stream closed are collected while someone could see them, and at once when they can again.
test("a hidden tab collects nothing, and seen again it collects at once", async () => {
    await mount();
    await settle();
    expect(asked).toHaveLength(1);
    setVisibility("hidden");
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(1);
    setVisibility("visible");
    await settle();
    expect(asked).toHaveLength(2);
});

test("the network coming back collects at once", async () => {
    await mount();
    await settle();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(asked).toHaveLength(2);
});

test("a widget taken out of the page while it was collecting never asks again", async () => {
    await mount();
    document.querySelector("collect-test-chat")?.remove();
    await settle();
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(1);
});
