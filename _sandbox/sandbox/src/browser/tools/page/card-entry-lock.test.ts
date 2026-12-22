import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { unstubbed } from "@intentic/testing";
import { cardEntryLocked, liftAllCardLocks, lockCardEntry, lockedRefusal, lockShortEntry, maskLocked } from "./card-entry-lock.js";

// A page with the two events the lock listens for, and nothing else: anything more it touched would throw.
const fakePage = () => {
    const events = new EventEmitter();
    const page: Page = unstubbed<Page>("page", {
        // SAFETY: the lock only ever passes these two event names and a no-argument listener, which EventEmitter takes as is.
        on: ((event: string, listener: () => void) => {
            events.on(event, listener);
            return page;
        }) as Page["on"],
        // SAFETY: as `on`.
        off: ((event: string, listener: () => void) => {
            events.off(event, listener);
            return page;
        }) as Page["off"],
    });
    return { page, emit: (event: "domcontentloaded" | "close") => events.emit(event) };
};

const answerOf = (text: string) => ({ jsonrpc: "2.0" as const, id: 1, result: { content: [{ type: "text", text }, { type: "image", data: "…" }] } });

afterEach(() => liftAllCardLocks());

test("a page a card was typed into is not read back by screenshot, script or a request's detail until it loads another document", () => {
    const { page, emit } = fakePage();
    expect(lockedRefusal("web", "browser_take_screenshot")).toBeUndefined();
    lockCardEntry("web", page, "4242424242424242");
    for (const tool of ["browser_take_screenshot", "browser_evaluate", "browser_run_code_unsafe", "browser_network_request"]) {
        expect(lockedRefusal("web", tool)).toContain("payment card's details were typed");
    }
    // The page can still be read and driven, its card values masked; another browser is untouched.
    expect(lockedRefusal("web", "browser_snapshot")).toBeUndefined();
    expect(lockedRefusal("web", "browser_click")).toBeUndefined();
    expect(lockedRefusal("acct-1", "browser_take_screenshot")).toBeUndefined();
    emit("domcontentloaded");
    expect(cardEntryLocked("web")).toBe(false);
    expect(lockedRefusal("web", "browser_take_screenshot")).toBeUndefined();
});

test("every text answer masks what was typed, however the page spaced it, until the page closes", () => {
    const { page, emit } = fakePage();
    lockCardEntry("web", page, "4242424242424242");
    lockCardEntry("web", page, "314");
    lockCardEntry("web", page, "03/29");
    const snapshot = '- textbox "Card number": 4242 4242 4242 4242\n- textbox "CVC": 314\n- textbox "Expiry": 03 / 29, 03/29\n- text: Order 3141 for 23.40 EUR';
    const masked = JSON.stringify(maskLocked("web", answerOf(snapshot)));
    expect(masked).not.toContain("4242 4242");
    expect(masked).not.toContain(": 314\\n");
    expect(masked).toContain("Order 3141");
    expect(masked).not.toContain("03/29");
    expect(masked).toContain('"type":"image"');
    emit("close");
    expect(JSON.stringify(maskLocked("web", answerOf(snapshot)))).toContain("4242 4242 4242 4242");
});

test("a passcode typed into a page is kept from being read back like a card, without taking the page's own long ids for card numbers", () => {
    const { page, emit } = fakePage();
    lockShortEntry("x", page, "4071");
    expect(lockedRefusal("x", "browser_take_screenshot")).toContain("too short to be masked everywhere");
    expect(lockedRefusal("x", "browser_take_screenshot")).not.toContain("payment card");
    expect(lockedRefusal("x", "browser_snapshot")).toBeUndefined();
    const masked = JSON.stringify(maskLocked("x", answerOf('- textbox "Passcode": 4071\n- link "/i/chat/4242424242424242"')));
    expect(masked).not.toContain("4071");
    expect(masked).toContain("4242424242424242");
    emit("domcontentloaded");
    expect(lockedRefusal("x", "browser_take_screenshot")).toBeUndefined();
});
