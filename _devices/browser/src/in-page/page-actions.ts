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
    const shownSecrets = (window.intenticSecretFields ??= new WeakSet<Element>());

    // Never a secret's value, nor a name read off it: a password input, any field this document ever showed as one (a "show
    // password" button makes it text), one whose autocomplete names a password, one-time code, card number or CVC; any role.
    const isPasswordTag = (el: Element, tag: string): boolean =>
        tag === "input" && ((el instanceof HTMLInputElement && el.type === "password") || el.getAttribute("type")?.toLowerCase() === "password");
    const isSecret = (el: Element, tag: string): boolean => {
        if (isPasswordTag(el, tag)) {
            shownSecrets.add(el);
            return true;
        }
        if (shownSecrets.has(el)) {
            return true;
        }
        const ac = el.getAttribute("autocomplete")?.toLowerCase();
        return ac !== undefined && (ac.includes("password") || ac.includes("one-time-code") || ac.includes("cc-number") || ac.includes("cc-csc"));
    };

    const boxVisible = (node: Element, allowZeroOpacity: boolean): DOMRect | null => {
        const rect = node.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) {
            return null;
        }
        const style = window.getComputedStyle(node);
        return style.visibility !== "hidden" && style.display !== "none" && (allowZeroOpacity || style.opacity !== "0") ? rect : null;
    };

    const labelMaps = new WeakMap<Document | ShadowRoot, Map<string, HTMLElement>>();
    const labelByFor = (root: Document | ShadowRoot, id: string): HTMLElement | null => {
        let map = labelMaps.get(root);
        if (map === undefined) {
            map = new Map<string, HTMLElement>();
            for (const label of root.querySelectorAll("label[for]")) {
                const target = label.getAttribute("for");
                if (target !== null && target !== "" && !map.has(target) && label instanceof HTMLElement) {
                    map.set(target, label);
                }
            }
            labelMaps.set(root, map);
        }
        return map.get(id) ?? null;
    };

    const labelFor = (el: Element): HTMLElement | null => {
        if (
            el instanceof HTMLInputElement ||
            el instanceof HTMLButtonElement ||
            el instanceof HTMLSelectElement ||
            el instanceof HTMLTextAreaElement
        ) {
            if (el.labels != null) {
                return el.labels[0] ?? null;
            }
        }
        const wrapping = el.closest("label");
        if (wrapping instanceof HTMLElement) {
            return wrapping;
        }
        if (el.id === "") {
            return null;
        }
        const root = el.getRootNode();
        const inRoot = root instanceof Document || root instanceof ShadowRoot ? labelByFor(root, el.id) : null;
        return inRoot ?? (root === document ? null : labelByFor(document, el.id));
    };

    const visibleBox = (el: Element, tag: string): DOMRect | null => {
        // A box or a radio is often the real control at opacity 0 (Material/Fluent) or 0×0 under a visible <label>:
        // keep it when either the control itself or its visible label has a box on screen.
        const inputType = tag === "input" ? (el.getAttribute("type") ?? "").toLowerCase() : "";
        const drawnOver = inputType === "checkbox" || inputType === "radio";
        const box = boxVisible(el, drawnOver);
        if (box !== null) {
            return box;
        }
        if (!drawnOver) {
            return null;
        }
        const label = labelFor(el);
        return label !== null ? boxVisible(label, false) : null;
    };

    const INNER_CONTROLS =
        'a[href], button, input, textarea, select, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="link"], [role="tab"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="option"], [role="combobox"], [role="textbox"]';

    // Web components using ElementInternals (Fluent UI v3 `<fluent-button>`, `<fluent-radio>`, `<fluent-checkbox>`) or
    // closed shadow roots expose neither a native tag nor a `role` attribute. Infer their role from the custom tag name
    // only when no open shadow root already holds an interactive control (which `walk` collects directly, avoiding dupes).
    const customRoleOfTag = (tag: string): string | undefined => {
        if (!tag.includes("-")) {
            return undefined;
        }
        if (/(?:^|-)radio(?:-button)?$/.test(tag)) {
            return "radio";
        }
        if (/(?:^|-)checkbox$/.test(tag)) {
            return "checkbox";
        }
        if (/(?:^|-)switch$/.test(tag)) {
            return "switch";
        }
        if (/(?:^|-)button$/.test(tag)) {
            return "button";
        }
        if (/(?:^|-)(?:anchor|link)$/.test(tag)) {
            return "link";
        }
        if (/(?:^|-)tab$/.test(tag)) {
            return "tab";
        }
        if (/(?:^|-)menu-?item$/.test(tag)) {
            return "menuitem";
        }
        if (/(?:^|-)option$/.test(tag)) {
            return "option";
        }
        if (/(?:^|-)(?:combobox|select|dropdown)$/.test(tag)) {
            return "combobox";
        }
        if (/(?:^|-)(?:text-?field|text-?area)$/.test(tag)) {
            return "textbox";
        }
        return undefined;
    };
    const customRoleOf = (el: Element, tag: string, hasInner?: boolean): string | undefined => {
        if (!tag.includes("-")) {
            return undefined;
        }
        if (hasInner === true || (hasInner === undefined && el.shadowRoot != null && el.shadowRoot.querySelector(INNER_CONTROLS) !== null)) {
            return undefined;
        }
        return customRoleOfTag(tag);
    };

    // What a person calls an element: its own role when it states one, else its tag's, an input's by its type.
    const TAG_ROLES = new Map(Object.entries({ a: "link", button: "button", select: "combobox", textarea: "textbox" }));
    const INPUT_ROLES = new Map(Object.entries({ submit: "button", button: "button", reset: "button", checkbox: "checkbox", radio: "radio" }));
    for (const role of ["file", "password"]) {
        INPUT_ROLES.set(role, role);
    }
    const roleOf = (el: Element, tag: string, sec: boolean): string => {
        // A secret's own role is not read, so `role="textbox"` cannot turn a password input into a textbox.
        const explicit = sec ? null : el.getAttribute("role");
        if (explicit !== null && explicit !== "") {
            return explicit;
        }
        if (tag === "input") {
            return INPUT_ROLES.get((el.getAttribute("type") ?? "text").toLowerCase()) ?? "textbox";
        }
        return /^h[1-6]$/.test(tag)
            ? "heading"
            : (TAG_ROLES.get(tag) ?? customRoleOf(el, tag) ?? (el instanceof HTMLElement && el.isContentEditable ? "textbox" : "element"));
    };

    // Text projected into <slot>s inside a shadow-DOM control (e.g. `<fluent-button>` v2's `<button><slot></slot></button>`),
    // which neither `.textContent` nor jsdom's `.innerText` on the shadow `<button>` sees.
    const slottedText = (el: Element): string => {
        const slots = el.querySelectorAll("slot");
        if (slots.length === 0) {
            return "";
        }
        const parts: string[] = [];
        for (const slot of slots) {
            for (const node of slot.assignedNodes?.({ flatten: true }) ?? []) {
                const part = (node instanceof HTMLElement ? (node.innerText ?? node.textContent) : node.textContent) ?? "";
                if (part !== "") {
                    parts.push(part);
                }
            }
        }
        return parts.join(" ");
    };

    const cleanName = (value: string | null | undefined): string | undefined => {
        if (value === null || value === undefined) {
            return undefined;
        }
        const trimmed = value.trim();
        return trimmed === "" ? undefined : trimmed.replace(/\s+/g, " ").slice(0, 120);
    };

    // Evaluates accessible-name sources in priority order, stopping at the first non-empty match so cheap attributes
    // skip label queries, innerText layouts, slot traversals and shadow-root queries.
    const nameOf = (el: Element, sec: boolean): string => {
        const ariaLabel = cleanName(el.getAttribute("aria-label"));
        if (ariaLabel !== undefined) {
            return ariaLabel;
        }
        const root = el.getRootNode();
        const labelled = el.getAttribute("aria-labelledby");
        if (labelled !== null) {
            const parts: string[] = [];
            for (const id of labelled.trim().split(/\s+/)) {
                if (id === "") {
                    continue;
                }
                const inRoot = root instanceof Document || root instanceof ShadowRoot ? root.getElementById(id) : null;
                const node = inRoot ?? document.getElementById(id);
                if (node !== null) {
                    const part = node.innerText ?? node.textContent ?? "";
                    if (part.trim() !== "") {
                        parts.push(part);
                    }
                }
            }
            const byId = cleanName(parts.join(" "));
            if (byId !== undefined) {
                return byId;
            }
        }
        const label = labelFor(el);
        const labelName = cleanName(label?.innerText ?? label?.textContent);
        if (labelName !== undefined) {
            return labelName;
        }
        for (const attr of ["alt", "placeholder", "title", "name"]) {
            const fromAttr = cleanName(el.getAttribute(attr));
            if (fromAttr !== undefined) {
                return fromAttr;
            }
        }
        // innerText is what's visible; jsdom lays nothing out, so it has none and textContent stands in.
        const ownText = cleanName(el instanceof HTMLElement ? (el.innerText ?? el.textContent) : el.textContent);
        if (ownText !== undefined) {
            return ownText;
        }
        const slotted = cleanName(slottedText(el));
        if (slotted !== undefined) {
            return slotted;
        }
        if (root instanceof ShadowRoot && root.querySelectorAll(INNER_CONTROLS).length === 1) {
            const singleHost = root.host;
            const hostLabel = cleanName(singleHost.getAttribute("aria-label") ?? singleHost.getAttribute("title") ?? labelFor(singleHost)?.textContent);
            if (hostLabel !== undefined) {
                return hostLabel;
            }
        }
        if (!sec && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) {
            const ownValue = cleanName(el.value);
            if (ownValue !== undefined) {
                return ownValue;
            }
        }
        return "";
    };

    // Pictures, videos, sounds and drawings a person sees as content, so save_media has a ref to aim at: undefined for
    // anything else, null for decoration (an empty alt, aria-hidden, role presentation, or drawn under 64 px either way).
    // The size is the file's own pixels once loaded, else as drawn; a sound has none, and is listed only with its player.
    const MEDIA_TAGS = new Set(["img", "video", "audio", "canvas"]);
    const decorative = (el: Element): boolean =>
        el.getAttribute("aria-hidden") === "true" || ["presentation", "none"].includes(el.getAttribute("role") ?? "") || (el.tagName === "IMG" && el.getAttribute("alt") === "");
    // An img's natural size, a video's frame, a canvas's bitmap; as drawn while none of those is known yet.
    const sizeOf = (el: Element, box: DOMRect): string => {
        const [width, height] =
            el instanceof HTMLImageElement
                ? [el.naturalWidth, el.naturalHeight]
                : el instanceof HTMLVideoElement
                  ? [el.videoWidth, el.videoHeight]
                  : el instanceof HTMLCanvasElement
                    ? [el.width, el.height]
                    : [0, 0];
        return width > 0 && height > 0 ? `${width}×${height}` : `${Math.round(box.width)}×${Math.round(box.height)}`;
    };
    const mediaOf = (el: Element, tag: string, box: DOMRect): { readonly role: string; readonly size: string } | null | undefined => {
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
    const valueOf = (el: Element, role: string, sec: boolean): string | undefined => {
        if (role === "checkbox" || role === "radio" || role === "switch") {
            if (el instanceof HTMLInputElement) {
                return el.checked ? "checked" : "unchecked";
            }
            const aria = el.getAttribute("aria-checked");
            if (aria === "true" || aria === "false") {
                return aria === "true" ? "checked" : "unchecked";
            }
            const checked: unknown = Reflect.get(el, "checked");
            if (checked === true || checked === false) {
                return checked ? "checked" : "unchecked";
            }
            try {
                if (el.matches(":checked")) {
                    return "checked";
                }
            } catch {
                // ignore unsupported pseudo-class
            }
            return "unchecked";
        }
        if (sec || role === "password" || role === "button") {
            return undefined;
        }
        const value = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement ? el.value : "";
        return value === "" ? undefined : value.slice(0, 120);
    };
    // Roles listed even with no name, since they are aimed at by ref; past the cap, media is still listed, this many more,
    // since a sidebar that fills the list (ChatGPT's chat history) would otherwise hide the picture the agent came for.
    const NAMELESS = new Set(["textbox", "password", "checkbox", "radio", "file"]);
    const MEDIA_BEYOND = 20;

    // Shadow roots are walked; iframes are not, since a cross-document ref couldn't be acted on from here.
    const DIRECT_UPPER = new Set(["BUTTON", "INPUT", "TEXTAREA", "SELECT", "SUMMARY", "H1", "H2", "H3", "IMG", "VIDEO", "AUDIO", "CANVAS"]);
    const HOST_ROLES = new Set([
        "button",
        "radio",
        "checkbox",
        "switch",
        "link",
        "tab",
        "menuitem",
        "menuitemcheckbox",
        "menuitemradio",
        "option",
        "combobox",
        "textbox",
    ]);
    const isCandidate = (el: Element, upper: string): boolean => {
        if (DIRECT_UPPER.has(upper)) {
            return true;
        }
        if (upper === "A" && el.hasAttribute("href")) {
            return true;
        }
        if (el.hasAttribute("role") || el.hasAttribute("onclick")) {
            return true;
        }
        const ce = el.getAttribute("contenteditable");
        return ce === "" || ce === "true";
    };
    const found: Element[] = [];
    const walk = (root: Document | ShadowRoot): void => {
        for (const el of root.querySelectorAll("*")) {
            const rawTag = el.tagName;
            const upper = rawTag.toUpperCase();
            if (upper === "INPUT" && isPasswordTag(el, "input")) {
                shownSecrets.add(el);
            }
            const shadow = el.shadowRoot;
            const hasDash = rawTag.includes("-");
            const customInner = shadow != null && hasDash && shadow.querySelector(INNER_CONTROLS) !== null;
            // Skip a custom element host whose own shadow root already contains the real interactive control (e.g.
            // `<fluent-button role="button">` wrapping `<button><slot></slot></button>`), unless the host is a container.
            const hostRole = customInner ? el.getAttribute("role") : null;
            const skipHost = customInner && (hostRole === null || HOST_ROLES.has(hostRole));
            if (!skipHost && (isCandidate(el, upper) || (hasDash && !customInner && customRoleOfTag(rawTag.toLowerCase()) !== undefined))) {
                found.push(el);
            }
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
        if (full && beyond >= MEDIA_BEYOND) {
            break;
        }
        const tag = el.tagName.toLowerCase();
        // Once full, only media is looked at at all, and only so many more.
        if (full && !MEDIA_TAGS.has(tag)) {
            continue;
        }
        const box = visibleBox(el, tag);
        if (box === null) {
            continue;
        }
        const media = mediaOf(el, tag, box);
        if (media === null) {
            continue;
        }
        const sec = isSecret(el, tag);
        const role = media?.role ?? roleOf(el, tag, sec);
        const name = nameOf(el, sec);
        if (name === "" && media === undefined && !NAMELESS.has(role)) {
            continue;
        }
        if (full) {
            beyond += 1;
        }
        elements.push({ ref: `e${refs.length}`, role, name, value: valueOf(el, role, sec), size: media?.size === "" ? undefined : media?.size });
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
    // nothing the person can see. A visually hidden radio or checkbox (0×0 under a custom `<label>`) is clicked through
    // its visible label instead, as a person's pointer lands on it.
    let hitEl: Element = el;
    let box = el.isConnected ? el.getBoundingClientRect() : undefined;
    if (el.isConnected && (box === undefined || box.width <= 0 || box.height <= 0) && el.matches("input[type=checkbox i], input[type=radio i]")) {
        const root = el.getRootNode();
        const escaped = el.id === "" ? "" : (globalThis.CSS?.escape?.(el.id) ?? el.id.replace(/["\\]/g, "\\$&"));
        const inRoot = escaped !== "" && (root instanceof Document || root instanceof ShadowRoot) ? root.querySelector(`label[for="${escaped}"]`) : null;
        const label =
            (el instanceof HTMLInputElement ? el.labels?.[0] : null) ??
            el.closest("label") ??
            inRoot ??
            (escaped === "" ? null : document.querySelector(`label[for="${escaped}"]`));
        const labelBox = label?.getBoundingClientRect();
        if (label != null && labelBox !== undefined && labelBox.width > 0 && labelBox.height > 0) {
            hitEl = label;
            box = labelBox;
        }
    }
    if (box === undefined || box.width <= 0 || box.height <= 0) {
        return { ok: false, gone: true, message: `${ref} is gone from the page: take a fresh snapshot.` };
    }
    hitEl.scrollIntoView?.({ block: "center", inline: "center" });
    if (hitEl instanceof HTMLElement) {
        hitEl.focus?.();
    }
    const rect = hitEl.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const target = landsOn(hitEl, x, y);
    const init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y };
    target.dispatchEvent(new PointerEvent("pointerdown", init));
    target.dispatchEvent(new MouseEvent("mousedown", init));
    target.dispatchEvent(new PointerEvent("pointerup", init));
    target.dispatchEvent(new MouseEvent("mouseup", init));
    if (target instanceof HTMLElement) {
        target.click();
    } else {
        target.dispatchEvent(new MouseEvent("click", init));
    }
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
