import { pollUntil } from "@intentic/base/async";
import type { AskedDeed, IntenticBrowser, PersonAsked } from "@intentic/browser";
import { grantWith } from "../../device-testing.js";
import { fakeBrowser, type Staged } from "./browser-testing.js";
import { inPersonsBrowser, listedInBrowser, personsBrowser } from "./persons-browser.js";
import { browserTools } from "./tools.js";

// The person's own word in their own browser: what they are asked, what stops an agent, and what the list says afterwards.

const SANDBOX = "https://sandbox-1.example.dev";

interface Person {
    readonly mode?: "read" | "act";
    readonly url?: string;
    readonly answers?: PersonAsked;
    readonly front?: boolean;
}

const persons = (staged: Staged = {}, { mode, url = "https://shop.example/cart", answers = "yes", front = true }: Person = {}) => {
    const { web, calls } = fakeBrowser(staged);
    const asked: AskedDeed[] = [];
    const did: Parameters<IntenticBrowser["did"]>[0][] = [];
    const door: Pick<IntenticBrowser, "allowed" | "ask" | "did" | "front"> = {
        allowed: async (id) => ({ tab: { id, url, site: new URL(url).origin, front }, mode }),
        front: async (id) => void calls.push(`front ${id}`),
        ask: async (_tab, by, deed) => {
            expect(by).toEqual({ url: SANDBOX, name: "sandbox-1.example.dev" });
            asked.push(deed);
            return answers;
        },
        did: async (act) => void did.push(act),
    };
    return { web: inPersonsBrowser(web, door, () => SANDBOX), door, calls, asked, did };
};

const PAY = { about: () => ({ name: "Pay now", sensitive: true }) };

test("money, a password or a deletion is asked of the person each time, and done only on their yes", async () => {
    const yes = persons(PAY);
    await yes.web.click("e0");
    await yes.web.click("e0");
    await yes.web.fill("e1", "4111", true);
    expect(yes.asked).toEqual([
        { kind: "click", what: "Pay now" },
        { kind: "click", what: "Pay now" },
        { kind: "type", what: "Pay now", text: "4111", submit: true },
    ]);
    expect(yes.calls).toEqual(["click e0", "click e0", "fill e1 4111 submit"]);
    for (const [answers, says] of [
        ["no", /said no: you may not click "Pay now" on https:\/\/shop\.example/],
        ["waiting", /not answered yet/],
    ] as const) {
        const { web, calls } = persons(PAY, { answers });
        await expect(web.click("e0"), answers).rejects.toThrow(says);
        expect(calls).toEqual([]);
    }
});

test("anything else is done unasked, and so is all of it on a page of this computer", async () => {
    const other = persons();
    await other.web.click("e0");
    await other.web.fill("e1", "hello", true);
    const own = persons(PAY, { url: "http://localhost:5173/checkout" });
    await own.web.click("e0");
    expect([other.asked, own.asked]).toEqual([[], []]);
    expect([other.calls, own.calls]).toEqual([["click e0", "fill e1 hello submit"], ["click e0"]]);
});

test("a yes is for what stood there as it was asked", async () => {
    const names = ["Pay now", "Delete my account"];
    const { web, calls } = persons({ about: () => ({ name: names.shift() ?? "", sensitive: true }) });
    await expect(web.click("e0")).rejects.toThrow(/page changed while the person was asked/);
    expect(calls).toEqual([]);
});

test("a site the person lets agents only read is read and never acted on", async () => {
    const { web, calls } = persons({}, { mode: "read" });
    await web.snapshot();
    for (const act of [
        () => web.click("e0"),
        () => web.fill("e0", "a"),
        () => web.press("Enter"),
        () => web.hover("e0"),
        () => web.selectOption("e0", ["a"]),
        () => web.setFiles("e0", ["/a"]),
        () => web.evaluate("1", 1000),
    ]) {
        await expect(act()).rejects.toThrow(/lets agents read https:\/\/shop\.example/);
    }
    expect(calls).toEqual([]);
});

test("a tab comes in front as something is done in it, and stays behind while it is read", async () => {
    const { web, calls } = persons({}, { front: false });
    await web.snapshot();
    await web.text();
    expect(calls).toEqual([]);
    await web.click("e0");
    expect(calls).toEqual(["front T1", "click e0"]);
});

test("the tab in front of the person is not acted on before an agent looked at it or chose it", async () => {
    const { web, calls } = persons({ unchosen: true });
    await expect(web.click("button")).rejects.toThrow(/No tab is chosen yet/);
    expect(calls).toEqual([]);
});

test("each call is on the list the person reads, by the words that list has, and never with what was typed", async () => {
    const { web, door, did } = persons({}, { mode: "act" });
    const tools = listedInBrowser(browserTools(() => web), () => web, door, () => SANDBOX);
    const call = async (name: string, args: Record<string, unknown>): Promise<unknown> => await tools.find((tool) => tool.name === name)?.call(args, grantWith("agent"));
    await call("browser_navigate", { url: "https://shop.example/cart?token=1" });
    await call("browser_type", { target: "e3", element: "Card number", text: "4111 1111" });
    await call("browser_press_key", { key: "Enter" });
    await expect(call("browser_click", { target: " " })).rejects.toThrow();
    // told once the call has answered
    await pollUntil(async () => did.length === 4, { intervalMs: 5, timeoutMs: 2000 });
    const at = { by: "sandbox-1.example.dev", site: "https://shop.example" };
    expect(did).toEqual([
        { ...at, tool: "open", what: "shop.example/cart", ok: true },
        { ...at, tool: "fill", what: "Card number", ok: true },
        { ...at, tool: "key", what: "Enter", ok: true },
        { ...at, tool: "click", what: " ", ok: false },
    ]);
});

test("only Intentic OS has a browser of the person's own to drive", () => {
    expect(personsBrowser("/nonexistent/release.json")).toBeUndefined();
});
