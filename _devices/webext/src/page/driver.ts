// What only this extension runs in a page; the walk, the click, the select and the typing are @intentic/browser/in-page's,
// which the device's own browser runs too. Each helper is nested inside the function that uses it, since executeScript
// serializes and re-parses that function inside the page, where nothing else in this module exists.
import type { ActionResult } from "@intentic/browser/in-page";

// Runs inside the tab via chrome.scripting.executeScript, in the isolated world: same DOM as the page, separate JS
// heap, so neither side can see the other's variables. Refs live in window.intenticPageRefs, scoped to the
// document and dead on navigation, so a stale ref is refused rather than resolved to whatever now fills that slot.

// Describes an element before acting on it. `sensitive` is judged locally: this element or its enclosing form
// deals in passwords, money, or deletion.
export interface RefDescription {
    readonly ok: boolean;
    readonly role: string;
    readonly name: string;
    readonly sensitive: boolean;
}

// The slot pinFocusedField holds a field in, on the isolated world's window, where the page's own scripts never see it.
declare global {
    interface Window {
        intenticFocusPin?: { readonly pin: string; readonly el: HTMLElement } | undefined;
        // markDocument's mark: present for as long as this document is.
        intenticDocumentMark?: string;
    }
}

// The field in focus, before a stored secret is typed into it: whether there is one to type into, and whether it is a
// password input, which the sandbox's guard and its approval card name.
export interface FocusedField {
    readonly ok: boolean;
    readonly field: "password" | "text";
    readonly message: string;
}

/* ---- the injected functions ---- */

// Reads the page as a person would see it: innerText (not textContent) respects display:none and line breaks,
// avoiding a wall of concatenated nav labels.
export const readPageText = (): { url: string; title: string; text: string; truncated: boolean } => {
    const LIMIT = 40_000;
    const main = document.querySelector("main") ?? document.querySelector("article") ?? document.body;
    const raw = (main as HTMLElement | null)?.innerText ?? main?.textContent ?? "";
    const text = raw.replace(/\n{3,}/g, "\n\n").trim();
    return { url: location.href, title: document.title, text: text.slice(0, LIMIT), truncated: text.length > LIMIT };
};

// Resolves what a ref points at and whether acting on it needs confirmation. The sensitivity test is broad and
// cheap: over-asking costs a click, under-asking costs money. `pin` holds on to the element itself for the action
// that follows, since a snapshot taken while the person decides renumbers every ref, and the yes was for this
// element, not for whatever its ref names by then. One slot: actions run one at a time.
export const describeRef = (ref: string, pin?: string): RefDescription => {
    const refs = (window as unknown as { intenticPageRefs?: Element[] }).intenticPageRefs ?? [];
    const index = /^e(\d+)$/.exec(ref.trim());
    const el = index?.[1] === undefined ? undefined : refs[Number(index[1])];
    if (el === undefined || !el.isConnected) {
        return { ok: false, role: "", name: "", sensitive: false };
    }
    if (pin !== undefined) {
        (window as unknown as { intenticPinned?: { pin: string; el: Element } }).intenticPinned = { pin, el };
    }
    const text = ((el as HTMLElement).innerText ?? el.textContent ?? el.getAttribute("value") ?? el.getAttribute("aria-label") ?? "")
        .trim()
        .slice(0, 120);
    // Credential check is scoped to the nearest enclosing form/dialog/section, not page-wide, and to the form a control
    // names with `form=` from outside it. The markup says it in any language: a card number is `autocomplete="cc-…"`.
    const named = el.getAttribute("form");
    const scopes = [el.closest("form, dialog, [role='dialog'], [role='form'], section, article, main"), named === null ? null : document.getElementById(named)];
    const credentials =
        'input[type="password"], input[autocomplete*="password" i], input[autocomplete*="cc-"], input[name*="card" i], input[autocomplete*="one-time-code" i]';
    // A password field a "show password" button turned into text is still one (collectPage remembers it).
    const secrets = window.intenticSecretFields;
    const holdsCredentials = (scope: Element): boolean =>
        scope.querySelector(credentials) !== null || (secrets !== undefined && Array.from(scope.querySelectorAll("input")).some((input) => secrets.has(input)));
    // What the element says, including what an icon button or an <input type=submit> says only in its attributes.
    const button = el.matches('input[type="submit" i], input[type="button" i], input[type="image" i]');
    const said = [text, el.getAttribute("aria-label"), el.getAttribute("title"), button ? el.getAttribute("value") : null, button ? el.getAttribute("alt") : null]
        .filter((part) => part !== null)
        .join(" ");
    // Words, in English and in Polish (the owner's own UI language), each starting at a word's edge. Polish stems stay
    // open at the end so every inflection matches (zapłać, zapłacić, zapłata). `\b` is ASCII-only even under /u, so a
    // Polish letter would read as an edge; the edges are spelled as "no letter or digit" instead.
    // allow(dependency-text): pages' own button wording; an unmatched one is clicked unasked, so the lists err broad.
    const edge = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})`, "iu");
    const money = edge(
        [
            "(?:pay|buy|checkout|order|purchase|donate|transfer|withdraw|subscribe|send money)(?![\\p{L}\\p{N}])",
            // zapłać, opłać, wpłać, wypłać, dopłać, płacę; płatność, płatny; zapłata, wpłata, wypłata.
            "(?:za|o|do|w|wy)?pła[cć]",
            "(?:za|o|do|w|wy)pla[cć]",
            "płatn",
            "(?:za|w|wy)płat",
            // kup, kupuję, kupić, zakup, dokup, wykup; not a kupon (coupon).
            "(?:za|do|wy)?kup(?!on)",
            // zamów, zamówienie, zamawiam.
            "zam[óo]w",
            "zamaw",
            "przele[wj]",
            "subskry[bp]",
            "darowizn",
            "wesprz",
            "doład",
            "pieni[ąa]dz",
            "pieni[ęe]dz",
            "do\\s+kasy",
        ].join("|"),
    );
    const destructive = edge(
        [
            "(?:delete|remove|deactivate|close account|revoke|wipe|erase|uninstall|terminate)(?![\\p{L}\\p{N}])",
            // usuń, usunąć, usuwam, usunięcie.
            "usu[nńw]",
            "s?kas(?:uj|ow)",
            "dezaktyw",
            "unieważ",
            "uniewaz",
            "wyczy[śs]",
            "wyma[żz]",
            "odinstal",
            "opróżn",
            // Only with what they end: a bare "Zamknij", "Anuluj", "Cofnij" or "Zakończ" closes a dialog or a wizard.
            "zamk\\p{L}*\\s+kont",
            "(?:cofn|odbier|odebr)\\p{L}*\\s+dostęp",
            "(?:zakończ|anuluj|wypowi|rozwiąż)\\p{L}*\\s+(?:subskrypc|członkostw|umow|abonament|kont|plan)",
        ].join("|"),
    );
    const sensitive = scopes.some((scope) => scope !== null && holdsCredentials(scope)) || money.test(said) || destructive.test(said);
    return { ok: true, role: el.tagName.toLowerCase(), name: text, sensitive };
};

// The field a stored secret is about to be typed into: the one in focus, held by `pin` for typeSecretInto, since the
// sandbox's release of the value can wait minutes on a person and focus can wander meanwhile. Its own slot, apart
// from describeRef's, so a click while the secret is released cannot repoint it. Only the page's own document: a
// field inside a frame is refused by name, since the page tools never reach into frames either.
export const pinFocusedField = (pin: string): FocusedField => {
    window.intenticFocusPin = undefined;
    // Focus inside a shadow root shows on the document as its host; the field itself is further down.
    let el: Element | null = document.activeElement;
    while (el?.shadowRoot?.activeElement !== undefined && el.shadowRoot.activeElement !== null) {
        el = el.shadowRoot.activeElement;
    }
    if (el instanceof HTMLIFrameElement) {
        return { ok: false, field: "text", message: `The focused field is inside a frame of this page, where a secret cannot be typed.` };
    }
    // Text-like inputs only: a number or date input would mangle a secret, and a checkbox has nowhere to put one.
    const typeable = new Set(["text", "password", "email", "search", "tel", "url"]);
    const editable = (field: HTMLElement): boolean =>
        field instanceof HTMLInputElement
            ? typeable.has(field.type) && !field.disabled && !field.readOnly
            : field instanceof HTMLTextAreaElement
              ? !field.disabled && !field.readOnly
              : field.isContentEditable;
    if (!(el instanceof HTMLElement) || !editable(el)) {
        return { ok: false, field: "text", message: `No text field is focused on this page: click the field first, then type the secret again.` };
    }
    window.intenticFocusPin = { pin, el };
    return { ok: true, field: el instanceof HTMLInputElement && el.type === "password" ? "password" : "text", message: "" };
};

// Types a released secret into the field pinFocusedField held, as fillRef types (the native setter, then the events a
// framework listens for), and never submits: what happens to the form next is the agent's own, visible step. Refused
// when the page left the site the secret was released for, or the field left the page; the slot is emptied either way,
// so a pin is good for one value.
export const typeSecretInto = (pin: string, value: string, origin: string): ActionResult => {
    const pinned = window.intenticFocusPin;
    window.intenticFocusPin = undefined;
    if (location.origin !== origin) {
        return { ok: false, message: `The page moved to another site while the secret was being released, so nothing was typed.` };
    }
    if (pinned?.pin !== pin || !pinned.el.isConnected) {
        return {
            ok: false,
            gone: true,
            message: `The field that was focused left the page while the secret was being released, so nothing was typed. Click the field again, then type the secret again.`,
        };
    }
    const target = pinned.el;
    target.focus();
    if (target.isContentEditable) {
        target.textContent = value;
        target.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
        return { ok: true, message: `typed` };
    }
    const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter === undefined) {
        return { ok: false, message: `That field cannot be typed into, so nothing was typed.` };
    }
    setter.call(target, value);
    target.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
    target.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, message: `typed` };
};

// A key for the page as a whole, sent to whatever has focus (inside a shadow root too), with the legacy keyCode and
// which beside key and code: plenty of pages and editors still read `keyCode === 13` for Enter. keypress only for a
// key that types something or is Enter, as a browser sends it.
export const pressKeyOnPage = (key: string): ActionResult => {
    const CODES = new Map([
        ["Enter", 13],
        ["Escape", 27],
        ["Tab", 9],
        ["Backspace", 8],
        ["Delete", 46],
        [" ", 32],
        ["ArrowLeft", 37],
        ["ArrowUp", 38],
        ["ArrowRight", 39],
        ["ArrowDown", 40],
        ["PageUp", 33],
        ["PageDown", 34],
        ["Home", 36],
        ["End", 35],
    ]);
    let focused: Element | null = document.activeElement;
    while (focused?.shadowRoot?.activeElement != null) {
        focused = focused.shadowRoot.activeElement;
    }
    const target = focused ?? document.body;
    const single = key.length === 1;
    // A letter's or digit's keyCode is its capital's char code; punctuation's depends on the layout, and its char code
    // is another key's keyCode ("." is 46, Delete; "(" is 40, ArrowDown), so it gets none rather than a wrong one.
    const keyCode = CODES.get(key) ?? (single && /[a-z\d]/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
    const code = key === " " ? "Space" : single && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : single && /\d/.test(key) ? `Digit${key}` : key;
    const init = { bubbles: true, cancelable: true, composed: true, key, code, keyCode, which: keyCode };
    const down = target.dispatchEvent(new KeyboardEvent("keydown", init));
    if (down && (single || key === "Enter")) {
        target.dispatchEvent(new KeyboardEvent("keypress", { ...init, charCode: single ? key.charCodeAt(0) : 13 }));
    }
    target.dispatchEvent(new KeyboardEvent("keyup", init));
    return { ok: true, message: `pressed ${key}` };
};

// Marks the document an action is about to run in, and says where it is. The mark lives on the isolated world's
// window, which dies with the document, so the same mark read back after the action means the same document (a
// single-page app's route change keeps it), and another one means the page was replaced. An existing mark is kept,
// so two looks at one document always agree.
export interface DocumentMark {
    readonly url: string;
    readonly mark: string;
}

export const markDocument = (mark: string): DocumentMark => {
    window.intenticDocumentMark ??= mark;
    return { url: location.href, mark: window.intenticDocumentMark };
};

export const scrollPage = (direction: string, amount: number): { ok: boolean; message: string } => {
    const step = Math.round(window.innerHeight * 0.8) * Math.max(1, amount);
    const by = direction === "up" ? { top: -step } : direction === "left" ? { left: -step } : direction === "right" ? { left: step } : { top: step };
    window.scrollBy({ ...by, behavior: "instant" as ScrollBehavior });
    return { ok: true, message: `scrolled ${direction}` };
};
