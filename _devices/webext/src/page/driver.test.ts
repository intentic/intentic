import "@intentic/testing/dom";
import { collectPage } from "@intentic/browser/in-page";
import { askConfirm, OVERLAY_LOOK } from "./overlay.js";
import { markDocument, pinFocusedField, typeSecretInto } from "./driver.js";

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

/* A STORED SECRET, TYPED INTO THE FIELD IN FOCUS: the field is read and held first, and typed into only after the sandbox
   has released the value, which may be minutes later. */

const HERE = "http://localhost:3000";

// One element of the page by selector, of the kind the test needs it to be, or the test stops there.
const one = <T extends Element>(selector: string, kind: new () => T, root: ParentNode = document): T => {
    const found = root.querySelector(selector);
    if (!(found instanceof kind)) {
        throw new Error(`the page has no ${kind.name} at ${selector}`);
    }
    return found;
};

test("the focused field is held and named, a password input as a password field", () => {
    document.body.innerHTML = `<form><input id="user" /><input id="pw" type="password" /></form>`;
    one("#pw", HTMLInputElement).focus();
    expect(pinFocusedField("pin-1")).toEqual({ ok: true, field: "password", message: "" });
    one("#user", HTMLInputElement).focus();
    expect(pinFocusedField("pin-2")).toEqual({ ok: true, field: "text", message: "" });
});

test("nothing typeable in focus is refused, saying to click the field first", () => {
    document.body.innerHTML = `<button id="go">Go</button><input id="when" type="date" /><input id="off" disabled />`;
    for (const focused of [undefined, "go", "when"]) {
        if (focused !== undefined) {
            one(`#${focused}`, HTMLElement).focus();
        }
        const read = pinFocusedField("pin");
        expect(read.ok).toBe(false);
        expect(read.message).toBe(`No text field is focused on this page: click the field first, then type the secret again.`);
    }
    // Nothing was held, so nothing can be typed.
    expect(typeSecretInto("pin", "s3cret", HERE)).toMatchObject({ ok: false, gone: true });
});

test("a field inside a shadow root is the one held, not its host", () => {
    const host = document.createElement("div");
    document.body.append(host);
    host.attachShadow({ mode: "open" }).innerHTML = `<input type="password" />`;
    host.shadowRoot?.querySelector("input")?.focus();
    expect(pinFocusedField("pin").field).toBe("password");
    expect(typeSecretInto("pin", "s3cret", HERE).ok).toBe(true);
    expect(host.shadowRoot?.querySelector("input")?.value).toBe("s3cret");
});

test("the secret goes into the held field the way a framework reads it, without submitting the form", () => {
    document.body.innerHTML = `<form><input id="pw" type="password" /><button>Sign in</button></form>`;
    const field = one("#pw", HTMLInputElement);
    const events: string[] = [];
    for (const name of ["input", "change", "keydown", "submit"]) {
        (name === "submit" ? one("form", HTMLFormElement) : field).addEventListener(name, (event) => {
            events.push(name);
            event.preventDefault();
        });
    }
    field.focus();
    pinFocusedField("pin");
    // Focus wandered while the person decided; the secret still goes where it was asked for.
    one("button", HTMLButtonElement).focus();
    expect(typeSecretInto("pin", "s3cret", HERE)).toEqual({ ok: true, message: "typed" });
    expect(field.value).toBe("s3cret");
    expect(events).toEqual(["input", "change"]);
});

test("a pin is good for one value, on the site it was taken on, for the field it held", () => {
    document.body.innerHTML = `<input id="pw" type="password" />`;
    const field = one("#pw", HTMLInputElement);
    field.focus();
    pinFocusedField("pin");
    const elsewhere = typeSecretInto("pin", "s3cret", "https://evil.example");
    expect(elsewhere).toEqual({ ok: false, message: `The page moved to another site while the secret was being released, so nothing was typed.` });
    // The refusal spent the pin too.
    expect(typeSecretInto("pin", "s3cret", HERE)).toMatchObject({ ok: false, gone: true });

    field.focus();
    pinFocusedField("pin-2");
    expect(typeSecretInto("someone-else", "s3cret", HERE)).toMatchObject({ ok: false, gone: true });

    field.focus();
    pinFocusedField("pin-3");
    field.remove();
    const gone = typeSecretInto("pin-3", "s3cret", HERE);
    expect(gone).toMatchObject({ ok: false, gone: true });
    expect(gone.message).toContain("Click the field again");
    expect(field.value).toBe("");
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
