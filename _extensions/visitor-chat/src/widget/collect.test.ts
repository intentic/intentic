import "@intentic/testing/dom";
import type { WebchatPending, WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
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
let waiting: WebchatPending["replies"] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
    jest.useFakeTimers();
    asked = [];
    waiting = [];
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    // A thread that spoke before, so the widget has replies to collect.
    storeSpoke("collect-test");
    // SAFETY: the widget calls fetch with one URL and reads only the JSON body; the stand-in answers exactly that.
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        asked.push(String(input));
        const after = Number(new URL(String(input)).searchParams.get("after"));
        return Response.json({ replies: waiting.filter((reply) => reply.seq > after), cursor: waiting.at(-1)?.seq ?? 0 });
    }) as typeof fetch;
});

afterEach(() => {
    document.querySelector("collect-test-chat")?.remove();
    globalThis.fetch = realFetch;
    localStorage.clear();
    jest.useRealTimers();
});

const mount = (extra: Partial<WebchatPublicConfig> = {}): VisitorChatElement => {
    if (customElements.get("collect-test-chat") === undefined) {
        customElements.define("collect-test-chat", VisitorChatElement);
    }
    // SAFETY: the tag was defined as VisitorChatElement just above.
    const element = document.createElement("collect-test-chat") as VisitorChatElement;
    element.configure({ ...config, ...extra }, { base: "https://example.invalid", automationId: "collect-test" });
    document.body.append(element);
    return element;
};

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
        await Promise.resolve();
    }
};

const said = (element: VisitorChatElement): (string | null)[] => [...(element.shadowRoot?.querySelectorAll(".msg") ?? [])].map((node) => node.textContent);

// Replies written after the stream closed are collected while someone could see them, and at once when they can again.
test("a hidden tab collects nothing; seen again, or back online, it collects at once", async () => {
    mount();
    await settle();
    expect(asked).toHaveLength(1);
    setVisibility("hidden");
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(1);
    setVisibility("visible");
    await settle();
    expect(asked).toHaveLength(2);
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(asked).toHaveLength(3);
});

test("a widget taken out of the page while it was collecting never asks again", async () => {
    mount().remove();
    await settle();
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(1);
});

test("a reply two passes both asked for is shown once", async () => {
    waiting = [{ seq: 1, at: 1, text: "a person wrote back" }];
    const element = mount();
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(asked).toHaveLength(2);
    expect(said(element)).toEqual(["a person wrote back"]);
});

test("a reply to the chat the visitor just left does not land in the new one", async () => {
    waiting = [{ seq: 7, at: 1, text: "about the old question" }];
    const element = mount();
    element.shadowRoot?.querySelector<HTMLButtonElement>(".reset")?.click();
    await settle();
    expect(asked).toHaveLength(1);
    expect(said(element)).toEqual([]);
});

test("the panel says an AI answers unless the owner turned that off, and the owner's wording is text, not markup", () => {
    const disclosure = (extra: Partial<WebchatPublicConfig>): Element | null | undefined => {
        const element = mount(extra);
        const line = element.shadowRoot?.querySelector(".ai-disclosure");
        element.remove();
        return line;
    };
    expect(disclosure({ aiDisclosure: true })?.textContent).toContain("AI assistant");
    expect(disclosure({ aiDisclosure: false })).toBeNull();
    const custom = disclosure({ aiDisclosure: true, aiDisclosureText: "<b>Check this</b>" });
    expect([custom?.textContent, custom?.childElementCount]).toEqual(["<b>Check this</b>", 0]);
});
