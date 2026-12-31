import "@intentic/testing/dom";
import type { WebchatPending, WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { VisitorChatElement } from "./element.js";
import { storeSpoke } from "./identity.js";

const config: WebchatPublicConfig = {
    automationId: "collect-test", title: "Ask", greeting: "", accent: "#e47100", position: "bottom-right",
    access: "public", requireName: false, antiBot: "off", aiDisclosure: false, answeredBy: "agent",
};

// The page's visibility, as the test sets it.
let visibility: DocumentVisibilityState = "visible";
const setVisibility = (next: DocumentVisibilityState): void => {
    visibility = next;
    document.dispatchEvent(new Event("visibilitychange"));
};

let asked: string[] = [];
let waiting: WebchatPending["replies"] = [];
let state: WebchatPending["state"];
// How the sandbox is off, when it is: nothing answers, or its tunnel does.
let off: "silent" | number | undefined;
// What it says to a message it does not take.
let refusal: { status: number; error: string } | undefined;
// What the sandbox streams back on a message, as SSE; the stream closes after it.
let streamed = "";
let sent: unknown[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => {
    jest.useFakeTimers();
    asked = [];
    waiting = [];
    state = undefined;
    streamed = "";
    off = undefined;
    refusal = undefined;
    sent = [];
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    // A thread that spoke before, so the widget has replies to collect.
    storeSpoke("collect-test");
    // SAFETY: the widget calls fetch with one URL and reads only the body; the stand-in answers exactly that.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (off !== undefined) {
            asked.push(String(input));
            if (off === "silent") {
                throw new TypeError("Failed to fetch");
            }
            return new Response("<h1>Bad gateway</h1>", { status: off });
        }
        if (init?.method === "POST" && refusal !== undefined) {
            return Response.json({ error: refusal.error }, { status: refusal.status });
        }
        if (init?.method === "POST") {
            sent.push(JSON.parse(String(init.body)));
            return new Response(streamed);
        }
        asked.push(String(input));
        const after = Number(new URL(String(input)).searchParams.get("after"));
        return Response.json({ replies: waiting.filter((reply) => reply.seq > after), cursor: waiting.at(-1)?.seq ?? 0, state });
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
    for (let turn = 0; turn < 60; turn += 1) {
        await Promise.resolve();
    }
};

const said = (element: VisitorChatElement): (string | null)[] => [...(element.shadowRoot?.querySelectorAll(".msg") ?? [])].map((node) => node.textContent);

const write = async (element: VisitorChatElement, text: string): Promise<void> => {
    const composer = element.shadowRoot?.querySelector("textarea");
    if (composer == null) {
        throw new Error("the panel has no composer");
    }
    composer.value = text;
    composer.dispatchEvent(new Event("input"));
    element.shadowRoot?.querySelector<HTMLButtonElement>(".send")?.click();
    await settle();
};
const open = (element: VisitorChatElement): void => element.shadowRoot?.querySelector<HTMLButtonElement>(".launcher")?.click();
const event = (name: string, data: string | number): string => `event: ${name}\ndata: ${data}\n\n`;
const dotted = (element: VisitorChatElement): boolean => element.shadowRoot?.querySelector<HTMLElement>(".unread")?.hidden === false;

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
    // A chat only people answer has no AI to disclose; one that may turn to it says that much.
    expect(disclosure({ aiDisclosure: true, answeredBy: "person" })).toBeNull();
    expect(disclosure({ aiDisclosure: true, answeredBy: "either" })?.textContent).toContain("A person or an AI assistant");
});

test("a page loaded again draws the whole conversation, each side as its own, and marks only what was not read", async () => {
    waiting = [
        { seq: 1, at: 1, text: "Do you ship?", from: "visitor" },
        { seq: 2, at: 2, text: "We do.", from: "agent" },
        { seq: 3, at: 3, text: "To Poland by Friday, too.", from: "person" },
    ];
    const first = mount();
    await settle();
    expect([...(first.shadowRoot?.querySelectorAll<HTMLElement>(".msg") ?? [])].map((node) => [node.className, node.dataset["who"], node.textContent])).toEqual([
        ["msg visitor", undefined, "Do you ship?"],
        ["msg agent", "AI assistant", "We do."],
        ["msg person", "Our team", "To Poland by Friday, too."],
    ]);
    expect(dotted(first)).toBe(true);
    open(first);
    expect(dotted(first)).toBe(false);
    first.remove();
    const again = mount();
    await settle();
    expect([said(again).length, dotted(again)]).toEqual([3, false]);
});

test("a message a person is to answer says so once, is asked about often while somebody watches, and gets its answer in place", async () => {
    const element = mount({ answeredBy: "person" });
    open(element);
    await settle();
    streamed = event("seq", 1) + event("pending", "Thanks! A person will answer you here.") + event("done", "");
    await write(element, "Is anyone there?");
    expect(sent).toEqual([expect.objectContaining({ content: "Is anyone there?", key: expect.stringMatching(/^[0-9a-f-]{36}$/) })]);
    expect(said(element)).toEqual(["Is anyone there?", "Thanks! A person will answer you here."]);
    waiting = [{ seq: 1, at: 1, text: "Is anyone there?", from: "visitor" }];
    state = "waiting";
    const before = asked.length;
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(asked).toHaveLength(before + 1);
    expect(said(element)).toEqual(["Is anyone there?", "Thanks! A person will answer you here."]);
    waiting.push({ seq: 2, at: Date.now(), text: "I am.", from: "person" });
    state = undefined;
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(said(element)).toEqual(["Is anyone there?", "I am."]);
    // A person writes one thing in several messages: the next is asked about as often, for a while.
    waiting.push({ seq: 3, at: Date.now(), text: "What do you need?", from: "person" });
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(said(element)).toEqual(["Is anyone there?", "I am.", "What do you need?"]);
    for (let quiet = 0; quiet < 80; quiet += 1) {
        jest.advanceTimersByTime(4_000);
        await settle();
    }
    const over = asked.length;
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(asked).toHaveLength(over);
});

test("an answer that streamed here is not drawn again when the sandbox hands it over", async () => {
    const element = mount();
    open(element);
    await settle();
    streamed = event("seq", 1) + event("delta", "We ") + event("delta", "do.") + event("seq", 2) + event("done", "");
    await write(element, "Do you ship?");
    waiting = [
        { seq: 1, at: 1, text: "Do you ship?", from: "visitor" },
        { seq: 2, at: 2, text: "We do.", from: "agent" },
    ];
    jest.advanceTimersByTime(20_000);
    await settle();
    expect(said(element)).toEqual(["Do you ship?", "We do."]);
});

test("an answer cut off on its way is collected whole, in place of the part that came", async () => {
    const element = mount();
    open(element);
    await settle();
    streamed = event("seq", 1) + event("delta", "We sh");
    waiting = [{ seq: 1, at: 1, text: "Do you ship?", from: "visitor" }];
    state = "writing";
    await write(element, "Do you ship?");
    // What came stands, with the dots under it.
    expect(said(element)).toEqual(["Do you ship?", "We sh", ""]);
    waiting.push({ seq: 2, at: 2, text: "We ship everywhere.", from: "agent" });
    state = undefined;
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(said(element)).toEqual(["Do you ship?", "We ship everywhere."]);
    // An agent says nothing more unasked, so it is asked about at the ordinary pace again.
    const answered = asked.length;
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(asked).toHaveLength(answered);
});

test.each([
    ["dark", "dark"],
    ["only light", "light"],
    ["light dark", undefined],
    ["normal", undefined],
])("a page drawn as %p has the panel drawn as %p, and one that does not say leaves it to the system", (declared, drawn) => {
    document.documentElement.style.colorScheme = declared;
    const element = mount();
    expect(element.dataset["scheme"]).toBe(drawn);
    document.documentElement.style.colorScheme = "dark";
    open(element);
    expect(element.dataset["scheme"]).toBe("dark");
    document.documentElement.style.colorScheme = "";
});

const part = (element: VisitorChatElement, selector: string): HTMLElement => {
    const found = element.shadowRoot?.querySelector<HTMLElement>(selector);
    if (found == null) {
        throw new Error(`the widget has no ${selector}`);
    }
    return found;
};
// What the visitor sees of a sandbox that may be off: the bubble, the panel, the panel's line about it.
const shown = (element: VisitorChatElement): boolean[] => [".launcher", ".panel", ".offline"].map((selector) => !part(element, selector).hidden);
const typed = (element: VisitorChatElement): string | undefined => element.shadowRoot?.querySelector("textarea")?.value;

test.each([["silent" as const], [502], [530]])("the bubble goes while the sandbox is off (%p) and comes back with it", async (how) => {
    const element = mount();
    await settle();
    expect(shown(element)).toEqual([true, false, false]);
    off = how;
    jest.advanceTimersByTime(90_000);
    await settle();
    expect(shown(element)[0]).toBe(false);
    off = undefined;
    jest.advanceTimersByTime(3 * 60_000);
    await settle();
    expect(shown(element)).toEqual([true, false, false]);
});

test("a visitor who never wrote is asked nothing for until the page is seen again, and then until the sandbox is back", async () => {
    localStorage.clear();
    const element = mount();
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(0);
    off = "silent";
    setVisibility("visible");
    await settle();
    expect([asked.at(-1)?.endsWith("/config"), shown(element)[0]]).toEqual([true, false]);
    off = undefined;
    jest.advanceTimersByTime(10 * 60_000);
    await settle();
    expect(shown(element)[0]).toBe(true);
    const back = asked.length;
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(back);
});

test("an open panel says the chat is offline, keeps what is typed, sends nothing, and goes on by itself", async () => {
    localStorage.clear();
    const element = mount({ answeredBy: "person" });
    off = "silent";
    open(element);
    await settle();
    expect(shown(element)).toEqual([true, true, true]);
    const before = asked.length;
    await write(element, "Is anyone there?");
    expect([asked.length - before, typed(element), said(element)]).toEqual([0, "Is anyone there?", []]);
    // Minutes into it the panel still asks about once a minute.
    for (let minute = 0; minute < 10; minute += 1) {
        jest.advanceTimersByTime(60_000);
        await settle();
    }
    off = undefined;
    jest.advanceTimersByTime(60_000);
    await settle();
    expect(shown(element)).toEqual([true, true, false]);
    streamed = event("seq", 1) + event("pending", "Someone will answer you here.") + event("done", "");
    part(element, ".send").click();
    await settle();
    expect([sent.length, typed(element), said(element)]).toEqual([1, "", ["Is anyone there?", "Someone will answer you here."]]);
});

test("a panel shut while the sandbox is off leaves no bubble behind", async () => {
    const element = mount();
    open(element);
    await settle();
    off = "silent";
    window.dispatchEvent(new Event("online"));
    await settle();
    part(element, ".close").click();
    expect(shown(element).slice(0, 2)).toEqual([false, false]);
});

test("a message that met a sandbox gone off, or was refused, goes back to the composer; only a refusal is explained", async () => {
    const element = mount();
    open(element);
    await settle();
    off = "silent";
    await write(element, "Do you ship?");
    expect([typed(element), said(element), shown(element)[2]]).toEqual(["Do you ship?", [], true]);
    off = undefined;
    window.dispatchEvent(new Event("online"));
    await settle();
    refusal = { status: 429, error: "this chat has reached today's limit, try again tomorrow" };
    await write(element, "Do you ship?");
    expect([typed(element), said(element), shown(element)[2]]).toEqual(["Do you ship?", ["this chat has reached today's limit, try again tomorrow"], false]);
});

test("a bot check the sandbox was not there to hand out is taken once it is back", async () => {
    localStorage.clear();
    const element = mount({ antiBot: "pow" });
    off = "silent";
    open(element);
    await settle();
    expect([part(element, ".gate").hidden, shown(element)[2]]).toEqual([true, true]);
    off = undefined;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(asked.filter((url) => url.includes("~challenge"))).toHaveLength(2);
});
