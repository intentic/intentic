import "@intentic/testing/dom";
import { collectPage } from "@intentic/browser/in-page";
import { askConfirm, OVERLAY_LOOK } from "./overlay.js";
import { markDocument } from "./driver.js";

// What only this extension runs in a page, against real DOM via jsdom, which cannot lay out elements or run a page's own
// JavaScript. The walk, the reading, the click and the typing are @intentic/browser's in-page suites'.

// jsdom lays out nothing (0×0 elements); stub a non-zero box so the visibility filter doesn't drop everything.
beforeEach(() => {
    Element.prototype.getBoundingClientRect = () => ({
        width: 100,
        height: 20,
        top: 0,
        left: 0,
        right: 100,
        bottom: 20,
        x: 0,
        y: 0,
        toJSON: () => ({}),
    });
    document.body.innerHTML = "";
});

// The question's panel in the page, which is the last thing on <html> while it is up.
const panel = (): Element | null => document.documentElement.lastElementChild;

// A person's click on the panel used to reach the page as a click outside the menu the agent had opened, and the page
// closed it; the click they allowed then had nothing to land on.
test("the question is not part of the page: a snapshot cannot list it, and the page hears nothing aimed at it", async () => {
    const heard: string[] = [];
    const listen = (event: Event): void => {
        heard.push(event.type);
    };
    const types = ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "focusin", "keydown"];
    for (const type of types) {
        document.addEventListener(type, listen, true);
    }
    try {
        const answer = askConfirm(`Your agent wants to click "Remove". Allow it?`, 100, "", OVERLAY_LOOK);
        const host = panel();
        expect(host?.tagName).toBe("DIV");
        expect(collectPage().elements.some((element) => element.name === "Allow" || element.name === "No")).toBe(false);
        for (const type of types) {
            host?.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, clientX: 230, clientY: 10, detail: 1 }));
        }
        expect(heard).toEqual([]);
        // Not one of those was the person's, so nothing was answered: the question runs out as a no.
        expect(await answer).toBe(false);
        expect(panel()?.tagName).toBe("BODY");
        // And the page hears its own events again once the question has gone.
        document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(heard).toEqual(["click"]);
    } finally {
        for (const type of types) {
            document.removeEventListener(type, listen, true);
        }
    }
});

// Only a trusted event is the person's, and jsdom cannot make one, so the panel's own window listener is caught as it
// is added and handed events that say they are, as Chrome's would. The buttons are laid out apart, so a pointer
// position says which one was pressed.
const askCaught = () => {
    const box = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
        const left = this.textContent === "Allow" ? 200 : this.textContent === "No" ? 100 : -1;
        return left < 0 ? box.call(this) : { width: 60, height: 20, top: 0, left, right: left + 60, bottom: 20, x: left, y: 0, toJSON: () => ({}) };
    };
    const add = window.addEventListener;
    const caught: EventListenerOrEventListenerObject[] = [];
    window.addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void => {
        if (type === "click") {
            caught.push(listener);
        }
        add(type, listener, options);
    };
    try {
        const answer = askConfirm(`Your agent wants to click "Remove". Allow it?`, 5_000, "", OVERLAY_LOOK);
        const send = (event: Event): void => {
            for (const listener of caught) {
                if ("handleEvent" in listener) {
                    listener.handleEvent(event);
                } else {
                    listener(event);
                }
            }
        };
        return { answer, send };
    } finally {
        window.addEventListener = add;
    }
};

// A press on the panel as Chrome delivers it: a real MouseEvent, aimed at the panel's host, saying whether it came
// from the person, and noting whether the panel prevented its default.
const press = (type: string, clientX: number, options: { readonly trusted?: boolean; readonly prevented?: string[] } = {}): MouseEvent =>
    new Proxy(new MouseEvent(type, { clientX, clientY: 10, detail: 1 }), {
        get: (event, key) =>
            key === "isTrusted"
                ? (options.trusted ?? true)
                : key === "target"
                  ? panel()
                  : key === "preventDefault"
                    ? () => options.prevented?.push(type)
                    : key === "stopImmediatePropagation"
                      ? () => undefined
                      : Reflect.get(event, key, event),
    });

test("only the person's own click answers, by the button under their pointer, and a press never takes focus", async () => {
    const { answer, send } = askCaught();
    const prevented: string[] = [];
    send(press("mousedown", 230, { prevented }));
    expect(prevented).toEqual(["mousedown"]);
    // The agent's click on Allow, or the page's, is not the person's.
    send(press("click", 230, { trusted: false }));
    // Nor is a click between the buttons an answer.
    send(press("click", 180));
    expect(panel()?.tagName).toBe("DIV");
    send(press("click", 230));
    expect(await answer).toBe(true);
    expect(panel()?.tagName).toBe("BODY");
});

test("the person's click on No is a no", async () => {
    const { answer, send } = askCaught();
    send(press("click", 130));
    expect(await answer).toBe(false);
});

test("a document keeps its mark across looks, so an action can tell the same page from a replaced one", () => {
    const first = markDocument("one");
    expect(first.mark).toBe("one");
    expect(first.url).toBe(location.href);
    expect(markDocument("two").mark).toBe("one");
    // A new document starts with no mark: its isolated world is new.
    delete window.intenticDocumentMark;
    expect(markDocument("three").mark).toBe("three");
});
