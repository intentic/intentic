import "@intentic/testing/dom";
import { renderPage, toPageState } from "../page.js";
import { clickRef, collectPage, selectRef } from "./page-actions.js";

// The page's half against real DOM via jsdom, which is enough for the judgements that matter (what's clickable, what to
// call it, what never leaves the page) but cannot lay out elements or run a page's own JavaScript: that is
// browser.integration.test.ts, in a real Chromium.

// jsdom lays out nothing (0×0 elements); stub a non-zero box so the visibility filter doesn't drop everything.
beforeEach(() => {
    Element.prototype.getBoundingClientRect = () => ({ width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20, x: 0, y: 0, toJSON: () => ({}) });
    document.body.innerHTML = "";
});

test("the walk names what a person could act on, and never says a password", () => {
    document.title = "Inbox";
    document.body.innerHTML = `
        <a href="/one">Invoice 2291</a>
        <input type="text" name="q" value="unpaid" />
        <input type="password" name="pw" value="hunter2" />
        <button>Send</button>
        <div>not interesting</div>`;
    const page = collectPage();
    const rendered = renderPage(toPageState(page), page.truncated);
    expect(rendered).toContain(`[e0] link "Invoice 2291"`);
    expect(rendered).toContain(`[e1] textbox "q" = "unpaid"`);
    expect(rendered).toContain(`[e3] button "Send"`);
    // The password field is listed; its value never is.
    expect(rendered).toContain(`[e2] password`);
    expect(rendered).not.toContain(`hunter2`);
});

// Material Design (every form of Google's) lays the real radio at opacity 0 over a drawn one and names it with a label.
test("a radio or a box the page draws itself is listed by its label, says whether it is ticked, and takes a click", () => {
    document.body.innerHTML = `
        <div role="radiogroup" aria-label="Ads">
            <input type="radio" name="ads" id="yes" style="opacity: 0" /><label for="yes">Yes, it has ads</label>
            <input type="radio" name="ads" id="no" style="opacity: 0" /><label for="no">No ads</label>
        </div>
        <label><input type="checkbox" style="opacity: 0" />I accept</label>
        <input type="radio" />
        <button style="opacity: 0">Faded out</button>`;
    const listed = (): unknown[] =>
        collectPage()
            .elements.filter((element) => element.role !== "radiogroup")
            .map((element) => [element.role, element.name, element.value]);
    expect(listed()).toEqual([
        ["radio", "Yes, it has ads", "unchecked"],
        ["radio", "No ads", "unchecked"],
        ["checkbox", "I accept", "unchecked"],
        ["radio", "on", "unchecked"],
    ]);
    const no = collectPage().elements.find((element) => element.name === "No ads");
    expect(clickRef(no?.ref ?? "none").ok).toBe(true);
    expect(listed()[1]).toEqual(["radio", "No ads", "checked"]);
});

// A secret reaches the agent by none of the routes a page offers: a role it gives the field, a field that says what it
// holds only in its autocomplete, a value read as a name, or a "show password" button that makes it a text input.
test.each([
    [`<input type="password" role="textbox" aria-label="Password" value="hunter2" />`, "Password"],
    [`<input type="password" value="hunter2" />`, ""],
    [`<input type="text" autocomplete="one-time-code" value="hunter2" />`, ""],
    [`<input aria-label="New" autocomplete="NEW-PASSWORD" value="hunter2" />`, "New"],
    [`<input aria-label="Card number" autocomplete="cc-number" value="hunter2" />`, "Card number"],
    [`<input aria-label="CVC" autocomplete="billing cc-csc" value="hunter2" />`, "CVC"],
])("a secret field's value is not reported: %s", (field, name) => {
    document.body.innerHTML = `${field}<input aria-label="Name on card" autocomplete="cc-name" value="Ada" />`;
    const { elements } = collectPage();
    expect(JSON.stringify(elements)).not.toContain("hunter2");
    expect(elements).toMatchObject([{ name }, { name: "Name on card", value: "Ada" }]);
});

test("a password field a show-password button turned into text stays secret for as long as the page does", () => {
    document.body.innerHTML = `<input id="pw" type="password" aria-label="Password" value="hunter2" /><button>Show</button>`;
    collectPage();
    // What a site's own button does; the field is the same element, now plain text.
    document.getElementById("pw")?.setAttribute("type", "text");
    expect(JSON.stringify(collectPage().elements)).not.toContain("hunter2");
});

test("elements inside a shadow root are found, because that is where half the web keeps its buttons", () => {
    const host = document.createElement("div");
    document.body.append(host);
    host.attachShadow({ mode: "open" }).innerHTML = `<button>Buy now</button>`;
    const page = collectPage();
    expect(page.elements.some((element) => element.name === "Buy now")).toBe(true);
});

test("a reference from a previous page is refused rather than clicking whatever took its place", () => {
    document.body.innerHTML = `<button id="a">One</button>`;
    collectPage();
    document.body.innerHTML = `<button id="b">Something else entirely</button>`;
    const result = clickRef("e0");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("fresh snapshot");
    // A ref that was never minted at all.
    expect(clickRef("e99").ok).toBe(false);
    expect(clickRef("button.submit").ok).toBe(false);
});

test("a dropdown can be chosen by the label a snapshot actually shows", () => {
    document.body.innerHTML = `<select><option value="gb">United Kingdom</option><option value="de">Germany</option></select>`;
    collectPage();
    expect(selectRef("e0", ["Germany"]).ok).toBe(true);
    expect((document.querySelector("select") as HTMLSelectElement).value).toBe("de");
    const missed = selectRef("e0", ["Atlantis"]);
    expect(missed.ok).toBe(false);
    // The refusal lists the valid options.
    expect(missed.message).toContain("United Kingdom");
});

// jsdom lays nothing out and has no hit test: `elementFromPoint` answers with what a pointer would land on here.
const pointingAt = (selector: string, run: () => void): void => {
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => document.querySelector(selector) });
    try {
        run();
    } finally {
        Reflect.deleteProperty(document, "elementFromPoint");
    }
};

// PrimeVue's menus: the snapshot names the li[role=menuitem], and the menu's command listens on a div inside it. A
// click dispatched on the li bubbles up and away from that div, so the tool said "clicked" and nothing ran; a person's
// pointer lands on the label, and so does this.
test("a click lands where a person's pointer would, so a menu listening inside its item hears it", () => {
    document.body.innerHTML = `<ul role="menubar"><li role="menuitem" aria-label="Remove"><div class="content"><a><span>Remove</span></a></div></li></ul>`;
    collectPage();
    const heard: string[] = [];
    document.querySelector(".content")?.addEventListener("click", () => heard.push("command"));
    pointingAt("span", () => expect(clickRef("e1").ok).toBe(true));
    expect(heard).toEqual(["command"]);
});

test("whatever covers the element at that point does not get the click instead", () => {
    document.body.innerHTML = `<div class="backdrop"></div><button>Save</button>`;
    collectPage();
    const clicked: string[] = [];
    document.querySelector(".backdrop")?.addEventListener("click", () => clicked.push("backdrop"));
    document.querySelector("button")?.addEventListener("click", () => clicked.push("button"));
    pointingAt(".backdrop", () => expect(clickRef("e0").ok).toBe(true));
    expect(clicked).toEqual(["button"]);
});

// Fluent UI / FAST Web Components v2 put `<button><slot></slot></button>` in shadow DOM with the label in light DOM;
// v3 (`ElementInternals`) and closed-shadow components expose neither a native tag nor a `role` attribute.
test("web component buttons, radios and checkboxes are listed once with their slotted or host names and checked state", () => {
    // v2-style: open shadow root with native <button> projecting light-DOM text through <slot>
    document.body.innerHTML = `
        <fluent-button id="v2">Save draft</fluent-button>
        <fluent-button id="v3">Next</fluent-button>
        <fluent-radio-group role="radiogroup" aria-label="Answer">
            <fluent-radio id="r-yes" aria-checked="true">Yes</fluent-radio>
            <fluent-radio id="r-no" aria-checked="false">No</fluent-radio>
        </fluent-radio-group>
        <fluent-checkbox id="cb" aria-checked="true">Accept terms</fluent-checkbox>
        <label for="r-ext">External label</label>
        <fluent-radio id="r-ext"></fluent-radio>`;
    const v2 = document.getElementById("v2")!;
    v2.attachShadow({ mode: "open" }).innerHTML = `<button part="control"><slot></slot></button>`;
    const v3 = document.getElementById("v3")!;
    v3.attachShadow({ mode: "open" }).innerHTML = `<span class="content"><slot></slot></span>`;

    // Re-parse collectPage alone as chrome.scripting.executeScript does, proving no outer closure leaked in.
    // SAFETY: re-parsing collectPage.toString() yields a function with collectPage's signature.
    const alone = new Function(`return (${collectPage.toString()})`)() as typeof collectPage;
    const rows = alone()
        .elements.filter((element) => element.role !== "radiogroup")
        .map((element) => [element.role, element.name, element.value]);
    expect(rows).toEqual([
        ["button", "Save draft", undefined],
        ["button", "Next", undefined],
        ["radio", "Yes", "checked"],
        ["radio", "No", "unchecked"],
        ["checkbox", "Accept terms", "checked"],
        ["radio", "External label", "unchecked"],
    ]);
});

test("a visually hidden 0x0 radio or checkbox is listed by its visible label and clicked through that label", () => {
    document.body.innerHTML = `
        <div role="radiogroup" aria-label="Choice">
            <input id="opt-yes" type="radio" name="choice" />
            <label for="opt-yes">Yes</label>
            <input id="opt-no" type="radio" name="choice" />
            <label for="opt-no">No</label>
        </div>`;
    const zero = { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) };
    const box = { width: 80, height: 20, top: 0, left: 0, right: 80, bottom: 20, x: 0, y: 0, toJSON: () => ({}) };
    Element.prototype.getBoundingClientRect = function (this: Element) {
        return this.tagName === "INPUT" ? zero : box;
    };

    const page = collectPage();
    const radios = page.elements.filter((element) => element.role === "radio");
    expect(radios.map((r) => [r.name, r.value])).toEqual([
        ["Yes", "unchecked"],
        ["No", "unchecked"],
    ]);

    const clicked: string[] = [];
    document.querySelector('label[for="opt-no"]')!.addEventListener("click", () => clicked.push("label-no"));
    expect(clickRef(radios[1]!.ref).ok).toBe(true);
    expect(clicked).toEqual(["label-no"]);
    const radio = document.getElementById("opt-no");
    expect(radio instanceof HTMLInputElement && radio.checked).toBe(true);
});

test("aria-labelledby resolves inside a shadow root and across multiple ids", () => {
    const host = document.createElement("div");
    document.body.append(host);
    host.attachShadow({ mode: "open" }).innerHTML = `
        <span id="a">Preview</span><span id="b">ratings</span>
        <button aria-labelledby="a b"></button>`;
    const page = collectPage();
    expect(page.elements).toMatchObject([{ role: "button", name: "Preview ratings" }]);
});
