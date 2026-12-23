import type { PageElement } from "../page.js";

/* WHAT RUNS INSIDE THE PAGE, for every browser an agent drives through its page (2026-12-21): the owner's, where the
   extension injects these with chrome.scripting.executeScript into its isolated world, and the device's own, where the
   CDP driver sends their source text through Runtime.evaluate (run.ts). Until then each had its own copy, and four fixes
   reached only the extension's: a password's value kept out of a snapshot, a value set the way React sees it, text a rich
   editor accepts, and a click landing where a person's pointer would.

   Each function is serialized and re-parsed in the page, where nothing else in this module exists: every helper is nested
   inside the function that uses it, and what one step leaves for the next sits on the page's window. Refs live in
   window.intenticPageRefs, scoped to the document and dead on navigation, so a stale ref is refused rather than resolved
   to whatever now fills that slot. */

declare global {
    interface Window {
        // The refs collectPage minted, by their number.
        intenticPageRefs?: Element[];
        // The element describeRef (describing.ts) pinned for the action the person was asked about.
        intenticPinned?: { readonly pin: string; readonly el: Element } | undefined;
        // Every field this document has shown as a password input, which collectPage remembers and checkField (typing.ts)
        // and describeRef read: a "show password" button turns one into a text input still holding the password.
        intenticSecretFields?: WeakSet<Element>;
    }
}

// Snapshot as it comes back from the tab; page.ts's RawSnapshot plus `loading`, the one thing
// only a real browser knows (nothing on the page vs. not yet).
export interface DriverSnapshot {
    readonly url: string;
    readonly title: string;
    readonly truncated: boolean;
    readonly loading: boolean;
    readonly elements: PageElement[];
}

// What an action reports back. `gone` is an element that was there when it was described and is not any more: a
// menu or popover the page closed in between, which the caller tells apart from a ref that never resolved.
export interface ActionResult {
    readonly ok: boolean;
    readonly gone?: boolean;
    readonly message: string;
    // Something about an action that did land that the agent should know: a field the page reformatted.
    readonly note?: string;
}

// Walks the page (piercing shadow roots), parks the ref table, and caps at page.ts's MAX_ELEMENTS (spelled
// here, since nothing is imported in the page), noting truncation rather than silently dropping it.
export const collectPage = (): DriverSnapshot => {
    const MAX = 150;
    const refs: Element[] = [];
    window.intenticPageRefs = refs;

    // Never a secret's value, nor a name read off it: a password input, any field this document ever showed as one (a "show
    // password" button makes it text), one whose autocomplete names a password, one-time code, card number or CVC; any role.
    const secret = (el: Element): boolean => {
        const shown = (window.intenticSecretFields ??= new WeakSet<Element>());
        if (el.matches("input[type=password i]")) {
            shown.add(el);
        }
        return shown.has(el) || el.matches("[autocomplete*=password i], [autocomplete*=one-time-code i], [autocomplete*=cc-number i], [autocomplete*=cc-csc i]");
    };

    const visible = (el: Element): boolean => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            return false;
        }
        const style = window.getComputedStyle(el);
        // A box or a radio is often the real control at opacity 0 over a drawn one (Material Design): a click lands on it.
        const drawnOver = el.matches("input[type=checkbox i], input[type=radio i]");
        return style.visibility !== "hidden" && style.display !== "none" && (drawnOver || style.opacity !== "0");
    };

    // What a person calls an element: its own role when it states one, else its tag's, an input's by its type.
    const TAG_ROLES = new Map(Object.entries({ a: "link", button: "button", select: "combobox", textarea: "textbox" }));
    const INPUT_ROLES = new Map(Object.entries({ submit: "button", button: "button", reset: "button", checkbox: "checkbox", radio: "radio" }));
    for (const role of ["file", "password"]) {
        INPUT_ROLES.set(role, role);
    }
    const roleOf = (el: Element): string => {
        // A secret's own role is not read, so `role="textbox"` cannot turn a password input into a textbox.
        const explicit = secret(el) ? null : el.getAttribute("role");
        const tag = el.tagName.toLowerCase();
        if (explicit !== null && explicit !== "") {
            return explicit;
        }
        if (tag === "input") {
            return INPUT_ROLES.get((el.getAttribute("type") ?? "text").toLowerCase()) ?? "textbox";
        }
        return /^h[1-6]$/.test(tag) ? "heading" : (TAG_ROLES.get(tag) ?? ((el as HTMLElement).isContentEditable ? "textbox" : "element"));
    };

    const nameOf = (el: Element): string => {
        const labelled = el.getAttribute("aria-labelledby");
        const byId = labelled === null ? null : document.getElementById(labelled.split(/\s+/)[0] ?? "");
        const label = (el as HTMLInputElement).labels?.[0];
        const candidates = [
            el.getAttribute("aria-label"),
            byId?.textContent ?? null,
            label?.innerText ?? label?.textContent ?? null,
            el.getAttribute("alt"),
            el.getAttribute("placeholder"),
            el.getAttribute("title"),
            el.getAttribute("name"),
            // innerText is what's visible; jsdom lays nothing out, so it has none and textContent stands in.
            (el as HTMLElement).innerText ?? el.textContent ?? "",
            secret(el) ? "" : ((el as HTMLInputElement).value ?? ""),
        ];
        const named = candidates.find((candidate) => typeof candidate === "string" && candidate.trim() !== "");
        return named?.trim().replace(/\s+/g, " ").slice(0, 120) ?? "";
    };

    // Pictures, videos, sounds and drawings a person sees as content, so save_media has a ref to aim at: undefined for
    // anything else, null for decoration (an empty alt, aria-hidden, role presentation, or drawn under 64 px either way).
    // The size is the file's own pixels once loaded, else as drawn; a sound has none, and is listed only with its player.
    const MEDIA_TAGS = new Set(["img", "video", "audio", "canvas"]);
    const decorative = (el: Element): boolean =>
        el.getAttribute("aria-hidden") === "true" || ["presentation", "none"].includes(el.getAttribute("role") ?? "") || (el.tagName === "IMG" && el.getAttribute("alt") === "");
    // An img's natural size, a video's frame, a canvas's bitmap; as drawn while none of those is known yet.
    const sizeOf = (el: Element, box: DOMRect): string => {
        const own = el as Partial<HTMLImageElement & HTMLVideoElement>;
        const [width, height] = [own.naturalWidth ?? own.videoWidth ?? own.width ?? 0, own.naturalHeight ?? own.videoHeight ?? own.height ?? 0];
        return width > 0 && height > 0 ? `${width}×${height}` : `${Math.round(box.width)}×${Math.round(box.height)}`;
    };
    const mediaOf = (el: Element): { readonly role: string; readonly size: string } | null | undefined => {
        const tag = el.tagName.toLowerCase();
        const box = el.getBoundingClientRect();
        if (!MEDIA_TAGS.has(tag)) {
            return undefined;
        }
        if (decorative(el) || (tag === "audio" && !el.hasAttribute("controls"))) {
            return null;
        }
        if (tag === "audio") {
            return { role: "audio", size: "" };
        }
        return box.width < 64 || box.height < 64 ? null : { role: tag, size: sizeOf(el, box) };
    };
    // A secret's value is never reported, only that the field exists; a box says whether it is ticked.
    const valueOf = (el: Element, role: string): string | undefined => {
        const input = el as HTMLInputElement;
        if (role === "checkbox" || role === "radio") {
            return input.checked ? "checked" : "unchecked";
        }
        return secret(el) || role === "password" || role === "button" || typeof input.value !== "string" || input.value === "" ? undefined : input.value.slice(0, 120);
    };
    // Roles listed even with no name, since they are aimed at by ref; past the cap, media is still listed, this many more,
    // since a sidebar that fills the list (ChatGPT's chat history) would otherwise hide the picture the agent came for.
    const NAMELESS = new Set(["textbox", "password", "checkbox", "radio", "file"]);
    const MEDIA_BEYOND = 20;

    // Shadow roots are walked; iframes are not, since a cross-document ref couldn't be acted on from here.
    const selector =
        'a[href], button, input, textarea, select, summary, [role], [onclick], [contenteditable=""], [contenteditable="true"], h1, h2, h3, img, video, audio, canvas';
    const found: Element[] = [];
    const walk = (root: Document | ShadowRoot): void => {
        for (const el of Array.from(root.querySelectorAll("*"))) {
            if (el.matches(selector)) {
                found.push(el);
            }
            const shadow = (el as Element & { shadowRoot?: ShadowRoot | null }).shadowRoot;
            if (shadow != null) {
                walk(shadow);
            }
        }
    };
    walk(document);

    const elements: PageElement[] = [];
    let beyond = 0;
    for (const el of found) {
        const full = elements.length >= MAX;
        // Once full, only media is looked at at all, and only so many more.
        const media = full && (beyond >= MEDIA_BEYOND || !MEDIA_TAGS.has(el.tagName.toLowerCase())) ? null : visible(el) ? mediaOf(el) : null;
        const role = media?.role ?? roleOf(el);
        const name = media === null ? "" : nameOf(el);
        if (media === null || (name === "" && media === undefined && !NAMELESS.has(role))) {
            continue;
        }
        beyond += full ? 1 : 0;
        elements.push({ ref: `e${refs.length}`, role, name, value: valueOf(el, role), size: media?.size === "" ? undefined : media?.size });
        refs.push(el);
    }
    return {
        url: location.href,
        title: document.title,
        truncated: found.length > 0 && elements.length - beyond >= MAX,
        loading: document.readyState !== "complete",
        elements,
    };
};

// Clicks like a person would: dispatches the pointer/mouse sequence first (some frameworks listen on pointerdown,
// not .click()), then calls click(). With `pin` (describeRef) it clicks the element the person was asked about.
export const clickRef = (ref: string, pin?: string): ActionResult => {
    const resolve = (): Element | undefined => {
        const pinned = window.intenticPinned;
        window.intenticPinned = undefined;
        if (pin !== undefined) {
            return pinned?.pin === pin ? pinned.el : undefined;
        }
        const index = /^e(\d+)$/.exec(ref.trim());
        return index?.[1] === undefined ? undefined : window.intenticPageRefs?.[Number(index[1])];
    };
    // The events go to what a person's pointer would land on, the innermost element at the centre, so they bubble
    // through every listener between it and the ref: PrimeVue's menus listen on a div INSIDE the li[role=menuitem]
    // a snapshot names, and a click dispatched on the li itself never reaches it (the tool said "clicked" and the
    // menu's command never ran). Anything else on top (an overlay, a backdrop) is not what was asked for: the ref
    // itself gets the click, as before.
    const landsOn = (el: Element, x: number, y: number): Element => {
        let hit = document.elementFromPoint?.(x, y) ?? null;
        while (hit?.shadowRoot) {
            const inner = hit.shadowRoot.elementFromPoint(x, y);
            if (inner === null || inner === hit) {
                break;
            }
            hit = inner;
        }
        for (let at: Node | null = hit; at !== null; at = at.parentNode ?? (at instanceof ShadowRoot ? at.host : null)) {
            if (at === el) {
                return hit ?? el;
            }
        }
        return el;
    };
    const el = resolve();
    if (el === undefined) {
        return { ok: false, message: `No element ${ref} on this page: take a fresh snapshot, the page has changed.` };
    }
    // No box is gone too: a menu hidden rather than removed still holds its items, and a click on one is a click on
    // nothing the person can see.
    const box = el.isConnected ? el.getBoundingClientRect() : undefined;
    if (box === undefined || box.width <= 0 || box.height <= 0) {
        return { ok: false, gone: true, message: `${ref} is gone from the page: take a fresh snapshot.` };
    }
    el.scrollIntoView?.({ block: "center", inline: "center" });
    (el as HTMLElement).focus?.();
    const rect = el.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const target = landsOn(el, x, y);
    const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y };
    target.dispatchEvent(new PointerEvent("pointerdown", init));
    target.dispatchEvent(new MouseEvent("mousedown", init));
    target.dispatchEvent(new PointerEvent("pointerup", init));
    target.dispatchEvent(new MouseEvent("mouseup", init));
    (target as HTMLElement).click();
    return { ok: true, message: `clicked` };
};

// What a dropdown was left holding, by what it shows for each option picked.
export interface SelectResult extends ActionResult {
    readonly picked?: readonly string[];
}

// Picks options by value or by the label a snapshot shows, as Playwright's selectOption does: a value first, then a label
// as written, then a label without case. Every one asked for must be there, a dropdown that takes one option refuses
// several, and an empty list clears the selection.
export const selectRef = (ref: string, values: readonly string[]): SelectResult => {
    const index = /^e(\d+)$/.exec(ref.trim());
    const el = index?.[1] === undefined ? undefined : window.intenticPageRefs?.[Number(index[1])];
    if (el === undefined || !el.isConnected) {
        return { ok: false, gone: true, message: `${ref} is gone from the page: take a fresh snapshot.` };
    }
    if (!(el instanceof HTMLSelectElement)) {
        return { ok: false, message: `${ref} is a ${el.tagName.toLowerCase()}, not a dropdown (<select>): click it to open its list, then click the option.` };
    }
    if (el.disabled) {
        return { ok: false, message: `${ref} is disabled.` };
    }
    if (!el.multiple && values.length > 1) {
        return { ok: false, message: `${ref} takes one option, not ${values.length}.` };
    }
    const options = Array.from(el.options);
    const label = (option: HTMLOptionElement): string => (option.label || option.text).trim();
    const picked: HTMLOptionElement[] = [];
    for (const value of values) {
        const wanted = value.trim().toLowerCase();
        const option =
            options.find((each) => each.value === value) ?? options.find((each) => label(each) === value) ?? options.find((each) => label(each).toLowerCase() === wanted);
        if (option === undefined) {
            const offered = options.slice(0, 30).map((each) => `"${label(each)}"`);
            const more = options.length > 30 ? ` and ${options.length - 30} more` : "";
            return { ok: false, message: `No option "${value}" in ${ref}. It has: ${offered.join(", ")}${more}.` };
        }
        if (option.disabled) {
            return { ok: false, message: `The option "${label(option)}" in ${ref} is disabled.` };
        }
        picked.push(option);
    }
    for (const option of options) {
        option.selected = picked.includes(option);
    }
    if (picked.length === 0) {
        el.selectedIndex = -1;
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, message: `selected`, picked: picked.map(label) };
};
