import "@intentic/testing/dom";
import type { WebchatPending, WebchatPublicConfig } from "@intentic/sandbox-contract/schemas/automations";
import { storeSpoke } from "./identity.js";
import { VisitorChatElement } from "./launcher.js";
import { createPanel } from "./panel/main.js";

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
let refusal: { status: number; error: string; code?: string; retryAfter?: number } | undefined;
// What the sandbox streams back on a message, as SSE; the stream closes after it.
let streamed = "";
let sent: unknown[] = [];
// How often a page asked for the panel's script.
let brought = 0;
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
    brought = 0;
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
            const { status, ...body } = refusal;
            return Response.json(body, { status });
        }
        if (init?.method === "POST") {
            sent.push(JSON.parse(String(init.body)));
            return new Response(streamed);
        }
        asked.push(String(input));
        const after = Number(new URL(String(input)).searchParams.get("after"));
        return Response.json({ replies: waiting.filter((reply) => reply.seq > after), cursor: waiting.at(-1)?.seq ?? 0, state, rev: 0 });
    }) as typeof fetch;
});

afterEach(() => {
    document.querySelector("collect-test-chat")?.remove();
    globalThis.fetch = realFetch;
    localStorage.clear();
    jest.useRealTimers();
});

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 60; turn += 1) {
        await Promise.resolve();
    }
};

const mount = async (extra: Partial<WebchatPublicConfig> = {}): Promise<VisitorChatElement> => {
    if (customElements.get("collect-test-chat") === undefined) {
        customElements.define("collect-test-chat", VisitorChatElement);
    }
    // SAFETY: the tag was defined as VisitorChatElement just above.
    const element = document.createElement("collect-test-chat") as VisitorChatElement;
    element.configure({ ...config, ...extra }, { base: "https://example.invalid", automationId: "collect-test" }, async () => {
        brought += 1;
        return createPanel;
    });
    document.body.append(element);
    // The page falls idle, which is when somebody with a conversation here gets the panel.
    jest.advanceTimersByTime(200);
    await settle();
    return element;
};

const part = (element: VisitorChatElement, selector: string): HTMLElement => {
    const found = element.shadowRoot?.querySelector<HTMLElement>(selector);
    if (found == null) {
        throw new Error(`the widget has no ${selector}`);
    }
    return found;
};
const each = (element: VisitorChatElement, selector: string): HTMLElement[] => [...(element.shadowRoot?.querySelectorAll<HTMLElement>(selector) ?? [])];
const open = async (element: VisitorChatElement): Promise<void> => {
    part(element, ".launcher").click();
    await settle();
};
const said = (element: VisitorChatElement): (string | null)[] => each(element, ".msg .words").map((node) => node.textContent);
// The line under the conversation: who is at an answer, or what became of one.
const note = (element: VisitorChatElement): string | null => part(element, ".tail").textContent;
const count = (element: VisitorChatElement): string | undefined => (part(element, ".count").hidden ? undefined : (part(element, ".count").textContent ?? ""));

const write = async (element: VisitorChatElement, text: string): Promise<void> => {
    const composer = element.shadowRoot?.querySelector("textarea");
    if (composer == null) {
        throw new Error("the panel has no composer");
    }
    composer.value = text;
    composer.dispatchEvent(new Event("input"));
    part(element, ".send").click();
    await settle();
};
const event = (name: string, data: string | number): string => `event: ${name}\ndata: ${data}\n\n`;

test("a page view costs the button alone: the panel comes for whoever goes for it, once", async () => {
    localStorage.clear();
    const element = await mount();
    jest.advanceTimersByTime(60_000);
    await settle();
    expect([brought, asked.length, each(element, ".panel").length]).toEqual([0, 0, 0]);
    part(element, ".launcher").dispatchEvent(new Event("pointerenter"));
    await open(element);
    expect([brought, each(element, ".panel").length]).toEqual([1, 1]);
});

// Replies written after the stream closed are collected while someone could see them, and at once when they can again.
test("a hidden tab collects nothing; seen again, or back online, it collects at once", async () => {
    await mount();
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
    (await mount()).remove();
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(1);
});

test("a reply two passes both asked for is shown once", async () => {
    waiting = [{ seq: 1, at: 1, text: "a person wrote back" }];
    const element = await mount();
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(asked).toHaveLength(3);
    await open(element);
    expect(said(element)).toEqual(["a person wrote back"]);
});

test("a reply to the chat the visitor just left does not land in the new one", async () => {
    waiting = [{ seq: 1, at: 1, text: "Do you ship?", from: "visitor" }];
    const element = await mount();
    await open(element);
    waiting.push({ seq: 2, at: 2, text: "about the old question", from: "agent" });
    window.dispatchEvent(new Event("online"));
    // Asked first, since the old one goes.
    part(element, ".reset").click();
    expect(part(element, ".asking").hidden).toBe(false);
    part(element, ".asking .loud").click();
    await settle();
    expect(said(element)).toEqual([]);
});

test("the panel says an AI answers unless the owner turned that off, and the owner's wording is text, not markup", async () => {
    const disclosure = async (extra: Partial<WebchatPublicConfig>): Promise<Element | undefined> => {
        const element = await mount(extra);
        await open(element);
        const line = each(element, ".ai-disclosure")[0];
        element.remove();
        return line;
    };
    expect((await disclosure({ aiDisclosure: true }))?.textContent).toContain("AI assistant");
    expect(await disclosure({ aiDisclosure: false })).toBeUndefined();
    const custom = await disclosure({ aiDisclosure: true, aiDisclosureText: "<b>Check this</b>" });
    expect([custom?.textContent, custom?.childElementCount]).toEqual(["<b>Check this</b>", 0]);
    // A chat only people answer has no AI to disclose; one that may turn to it says that much.
    expect(await disclosure({ aiDisclosure: true, answeredBy: "person" })).toBeUndefined();
    expect((await disclosure({ aiDisclosure: true, answeredBy: "either" }))?.textContent).toContain("A person or an AI assistant");
});

test("a page loaded again counts what was not read before it is opened, then draws the whole conversation, each side as its own", async () => {
    waiting = [
        { seq: 1, at: 1, text: "Do you ship?", from: "visitor" },
        { seq: 2, at: 2, text: "We do.", from: "agent" },
        { seq: 3, at: 3, text: "To Poland by Friday, too.", from: "person" },
    ];
    const first = await mount();
    expect([count(first), part(first, ".peek-text").textContent]).toEqual(["2", "To Poland by Friday, too."]);
    await open(first);
    expect(each(first, ".msg").map((node) => [node.classList[1], node.querySelector(".name")?.textContent, node.querySelector(".words")?.textContent])).toEqual([
        ["visitor", undefined, "Do you ship?"],
        ["agent", "AI assistant", "We do."],
        ["person", "Our team", "To Poland by Friday, too."],
    ]);
    expect(count(first)).toBeUndefined();
    first.remove();
    const again = await mount();
    expect(count(again)).toBeUndefined();
    await open(again);
    expect(said(again)).toHaveLength(3);
});

test("a message a person is to answer says so once, is asked about often while somebody watches, and gets its answer in place", async () => {
    const element = await mount({ answeredBy: "person" });
    await open(element);
    streamed = event("seq", 1) + event("pending", "person") + event("done", "");
    await write(element, "Is anyone there?");
    expect(sent).toEqual([expect.objectContaining({ content: "Is anyone there?", key: expect.stringMatching(/^[0-9a-f-]{36}$/) })]);
    expect([said(element), note(element)]).toEqual([["Is anyone there?"], "Someone will answer you here."]);
    waiting = [{ seq: 1, at: 1, text: "Is anyone there?", from: "visitor" }];
    state = "waiting";
    const before = asked.length;
    jest.advanceTimersByTime(4_000);
    await settle();
    expect(asked).toHaveLength(before + 1);
    expect([said(element), note(element)]).toEqual([["Is anyone there?"], "Someone will answer you here."]);
    waiting.push({ seq: 2, at: Date.now(), text: "I am.", from: "person" });
    state = undefined;
    jest.advanceTimersByTime(4_000);
    await settle();
    expect([said(element), note(element)]).toEqual([["Is anyone there?", "I am."], ""]);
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
    const element = await mount();
    await open(element);
    streamed = event("seq", 1) + event("delta", "We ") + event("delta", "do.") + event("seq", 2) + event("done", "");
    await write(element, "Do you ship?");
    // answered, so read
    expect(each(element, ".tick.read")).toHaveLength(1);
    waiting = [
        { seq: 1, at: 1, text: "Do you ship?", from: "visitor" },
        { seq: 2, at: 2, text: "We do.", from: "agent" },
    ];
    jest.advanceTimersByTime(20_000);
    await settle();
    expect(said(element)).toEqual(["Do you ship?", "We do."]);
});

test("an answer cut off on its way is collected whole, in place of the part that came", async () => {
    const element = await mount();
    await open(element);
    streamed = event("seq", 1) + event("delta", "We sh");
    waiting = [{ seq: 1, at: 1, text: "Do you ship?", from: "visitor" }];
    state = "writing";
    await write(element, "Do you ship?");
    // What came stands until the rest does.
    expect(said(element)).toEqual(["Do you ship?", "We sh"]);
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
])("a page drawn as %p has the chat drawn as %p, read again as it opens", async (declared, drawn) => {
    document.documentElement.style.colorScheme = declared;
    const element = await mount();
    expect(element.dataset["scheme"]).toBe(drawn);
    document.documentElement.style.colorScheme = "dark";
    await open(element);
    expect(element.dataset["scheme"]).toBe("dark");
    document.documentElement.style.colorScheme = "";
});

const isThere = (element: VisitorChatElement): boolean => !part(element, ".launcher").hidden;
const standings = (element: VisitorChatElement): (string | undefined)[] => each(element, ".msg").map((node) => node.dataset["standing"]);

test.each([["silent" as const], [502], [530]])("the button goes while the sandbox is off (%p) and comes back with it", async (how) => {
    const element = await mount();
    expect(isThere(element)).toBe(true);
    off = how;
    jest.advanceTimersByTime(90_000);
    await settle();
    expect(isThere(element)).toBe(false);
    off = undefined;
    jest.advanceTimersByTime(3 * 60_000);
    await settle();
    expect(isThere(element)).toBe(true);
});

test("a visitor who never wrote is asked nothing for until the page is seen again, and then until the sandbox is back", async () => {
    localStorage.clear();
    const element = await mount();
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(0);
    off = "silent";
    setVisibility("visible");
    await settle();
    expect([asked.at(-1)?.endsWith("/config"), isThere(element)]).toEqual([true, false]);
    off = undefined;
    jest.advanceTimersByTime(10 * 60_000);
    await settle();
    expect(isThere(element)).toBe(true);
    const back = asked.length;
    jest.advanceTimersByTime(60 * 60_000);
    await settle();
    expect(asked).toHaveLength(back);
});

test("what is written while the sandbox is off waits in the conversation, survives a reload, and goes out in order once it is back", async () => {
    const element = await mount();
    await open(element);
    off = "silent";
    await write(element, "Do you ship?");
    await write(element, "To Poland?");
    expect([said(element), standings(element), part(element, ".offline").hidden, note(element)]).toEqual([["Do you ship?", "To Poland?"], ["held", "held"], false, ""]);
    element.remove();
    off = undefined;
    streamed = event("seq", 1) + event("done", "");
    const again = await mount();
    await open(again);
    expect(sent.map((message) => (message as { content: string }).content)).toEqual(["Do you ship?", "To Poland?"]);
    // Each under the name it was first sent with, so one the sandbox had already is not filed twice.
    expect(new Set(sent.map((message) => (message as { nonce: string }).nonce)).size).toBe(2);
    expect(part(again, ".offline").hidden).toBe(true);
});

test("a panel shut while the sandbox is off leaves no button behind", async () => {
    const element = await mount();
    await open(element);
    off = "silent";
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(isThere(element)).toBe(true);
    part(element, ".close").click();
    expect(isThere(element)).toBe(false);
});

test("a message the chat does not take says why and stands there to be sent again", async () => {
    const element = await mount();
    await open(element);
    refusal = { status: 429, error: "too many", code: "today" };
    await write(element, "Do you ship?");
    expect([said(element), standings(element), part(element, ".msg .why").textContent]).toEqual([["Do you ship?"], ["failed"], "This chat has reached today's limit. Try again tomorrow."]);
    refusal = undefined;
    streamed = event("seq", 1) + event("delta", "We do.") + event("seq", 2) + event("done", "");
    each(element, ".msg .word")[0]?.click();
    await settle();
    expect([said(element), standings(element)]).toEqual([["Do you ship?", "We do."], ["kept", "kept"]]);
});

test("one that asks for a moment goes out by itself after it", async () => {
    const element = await mount();
    await open(element);
    refusal = { status: 429, error: "slow down", code: "slow", retryAfter: 5 };
    await write(element, "Do you ship?");
    expect([standings(element), sent.length]).toEqual([["held"], 0]);
    refusal = undefined;
    streamed = event("seq", 1) + event("done", "");
    jest.advanceTimersByTime(5_000);
    await settle();
    expect([standings(element), sent.length]).toEqual([["kept"], 1]);
});

test("a bot check is asked for with the first letter, and one the sandbox was not there to hand out again once it is back", async () => {
    localStorage.clear();
    const element = await mount({ antiBot: "pow" });
    await open(element);
    const challenges = (): number => asked.filter((url) => url.includes("~challenge")).length;
    expect(challenges()).toBe(0);
    off = "silent";
    await write(element, "Do you ship?");
    expect([challenges() > 0, standings(element)]).toEqual([true, ["held"]]);
    const before = challenges();
    off = undefined;
    window.dispatchEvent(new Event("online"));
    await settle();
    expect(challenges()).toBe(before + 1);
});
