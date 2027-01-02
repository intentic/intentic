import type { ActionResult } from "./page-actions.js";

declare global {
    interface Window {
        // Compiled payment/deletion regexes cached across describeRef calls on the same isolated document.
        intenticSensitiveRe?: readonly [RegExp, RegExp];
    }
}

/* WHAT AN AGENT IS TOLD OF A PAGE, AND WHAT THE PERSON IS ASKED ABOUT IT: its text, what a ref names and whether acting on
   it is theirs to say yes to, a key for the page as a whole, a scroll. For the person's own browser, whichever one it is:
   the one the extension sits in, or Intentic Browser on this computer. The rule of page-actions.ts holds here: each function
   is serialized and re-parsed in the page, so every helper is nested inside the function that uses it. */

// Describes an element before acting on it. `sensitive` is judged locally: this element or its enclosing form
// deals in passwords, money, or deletion.
export interface RefDescription {
    readonly ok: boolean;
    readonly role: string;
    readonly name: string;
    readonly sensitive: boolean;
}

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
    const index = /^e(\d+)$/.exec(ref.trim());
    const el = index?.[1] === undefined ? undefined : window.intenticPageRefs?.[Number(index[1])];
    if (el === undefined || !el.isConnected) {
        return { ok: false, role: "", name: "", sensitive: false };
    }
    if (pin !== undefined) {
        window.intenticPinned = { pin, el };
    }
    const root = el.getRootNode();
    const host = root instanceof ShadowRoot ? root.host : null;
    const rawText = ((el as HTMLElement).innerText ?? el.textContent ?? "").trim();
    const slottedText = (): string => {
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
        return parts.join(" ").trim();
    };
    const text = (rawText !== "" ? rawText : slottedText() || (el.getAttribute("value") ?? el.getAttribute("aria-label") ?? host?.getAttribute("aria-label") ?? ""))
        .trim()
        .slice(0, 120);
    // Credential check is scoped to the nearest enclosing form/dialog/section, crossing shadow boundaries, and to the
    // form a control names with `form=` from outside it. The markup says it in any language: a card number is `autocomplete="cc-…"`.
    const closestAcross = (start: Element, selector: string): Element | null => {
        for (let at: Element | null = start; at !== null; ) {
            const found = at.closest(selector);
            if (found !== null) {
                return found;
            }
            const nodeRoot = at.getRootNode();
            at = nodeRoot instanceof ShadowRoot ? nodeRoot.host : null;
        }
        return null;
    };
    const enclosing = closestAcross(el, "form, dialog, [role='dialog'], [role='form'], section, article, main");
    const named = el.getAttribute("form") ?? host?.getAttribute("form") ?? null;
    const namedForm = named === null ? null : document.getElementById(named);
    const credentials =
        'input[type="password"], input[autocomplete*="password" i], input[autocomplete*="cc-"], input[name*="card" i], input[autocomplete*="one-time-code" i]';
    // A password field a "show password" button turned into text is still one (collectPage remembers it).
    const secrets = window.intenticSecretFields;
    const holdsCredentials = (scope: Element | null): boolean => {
        if (scope === null) {
            return false;
        }
        if (scope.querySelector(credentials) !== null) {
            return true;
        }
        if (secrets === undefined) {
            return false;
        }
        for (const input of scope.querySelectorAll("input")) {
            if (secrets.has(input)) {
                return true;
            }
        }
        return false;
    };
    // What the element says, including what an icon button or an <input type=submit> says only in its attributes.
    const button =
        el.tagName.toUpperCase() === "INPUT" && /^(submit|button|image)$/i.test(el.getAttribute("type") ?? "");
    const hasCredentials = holdsCredentials(enclosing) || (namedForm !== enclosing && holdsCredentials(namedForm));
    let sensitive = hasCredentials;
    if (!sensitive) {
        const said = [
            text,
            el.getAttribute("aria-label"),
            el.getAttribute("title"),
            button ? el.getAttribute("value") : null,
            button ? el.getAttribute("alt") : null,
        ]
            .filter((part) => part !== null)
            .join(" ");
        // Words, in each language the editor speaks, since a page's are its own country's: each starts at a word's edge.
        // Polish stems stay open at the end so every inflection matches (zapłać, zapłacić, zapłata); the others end at an edge
        // too, for the longer words that mean something else (Entfernung, a distance; borrador, a draft; Bestellungen, a list).
        // `\b` is ASCII-only even under /u, so a Polish letter would read as an edge; the edges are spelled as "no letter or
        // digit" instead.
        // pages' own button wording; an unmatched one is clicked unasked, so the lists err broad.
        // Cache compiled Unicode regexes on the isolated window so repeated describeRef calls on the same document skip
        // recompiling four languages of alternations on every click/fill.
        let pair = window.intenticSensitiveRe;
        if (pair === undefined) {
            const edge = (words: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${words})`, "iu");
            const whole = (words: string): string => `(?:${words})(?![\\p{L}\\p{N}])`;
            pair = [
                edge(
                    [
                        whole("pay|buy|checkout|order|purchase|donate|transfer|withdraw|subscribe|send money"),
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
                        // German; "Zur Kasse" and "Bestellung abschließen", never a bare Bestellung.
                        whole("(?:be)?zahlen?|(?:be)?zahlung|kaufen?|bestellen?|kostenpflichtig|spenden?|(?:über|ueber)weis(?:en?|ung)|auszahl(?:en|ung)"),
                        whole("abonnieren|geld\\s+(?:senden|abheben)|zur\\s+kasse|bestellung\\s+(?:abschließen|aufgeben|absenden)"),
                        // Spanish.
                        whole("pag(?:ar|a|o)|pague|compr(?:ar|a|e|o)|don(?:ar|a)|transfer(?:ir|encia)|suscrib(?:ir|irse|irme|irte|ete)|suscríbe(?:te|se)"),
                        whole("(?:finalizar|tramitar|realizar)\\s+(?:la\\s+|el\\s+)?(?:compra|pedido)|(?:enviar|retirar)\\s+(?:dinero|fondos)"),
                        // French.
                        whole("pay(?:er|ez)|paiement|achet(?:er|ez)|achats?|command(?:er|ez)|virements?|abonnez-vous|[sm]['’]abonner"),
                        whole("passer\\s+(?:la\\s+|ma\\s+)?commande|faire\\s+un\\s+don|(?:envoyer|retirer)\\s+de\\s+l['’]argent"),
                    ].join("|"),
                ),
                edge(
                    [
                        whole("delete|remove|deactivate|close account|revoke|wipe|erase|uninstall|terminate"),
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
                        // German, Spanish and French, and again an ending only with what it ends.
                        whole("löschen?|entfernen?|deaktivieren?|deinstallieren?|widerrufen?|zurücksetzen|leeren"),
                        "konto\\s+(?:schließen|auflösen)|(?:abo|abonnement|mitgliedschaft|vertrag)\\s+(?:kündigen|beenden)",
                        whole("elimin(?:ar|a|e)|borr(?:ar|a|e)|quitar|suprimir|desactivar|desinstalar|revocar|vaciar"),
                        "cerrar\\s+(?:la\\s+|mi\\s+)?cuenta|(?:cancelar|anular)\\s+(?:la\\s+|mi\\s+)?(?:suscripci|membres|contrato)",
                        whole("supprim(?:er|ez)|effac(?:er|ez)|retir(?:er|ez)|enlever|désactiver|désinstaller|révoquer|vider|résilier"),
                        "(?:fermer|clôturer)\\s+(?:le\\s+|mon\\s+)?compte|annuler\\s+(?:l['’]|mon\\s+)?abonnement",
                    ].join("|"),
                ),
            ];
            window.intenticSensitiveRe = pair;
        }
        sensitive = pair[0].test(said) || pair[1].test(said);
    }
    // What a person would call it: a field shows no words of its own (a dropdown, every option's), so by its label.
    const called = (): string => {
        const field = !button && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement);
        const labels = field ? Array.from(el.labels ?? []).map((label) => label.textContent) : [];
        const names = [field ? null : text, button ? el.getAttribute("value") : null, ...labels];
        const stands = ["aria-label", "placeholder", "title"].map((attribute) => el.getAttribute(attribute));
        const words = names.concat(stands).map((part) => (part ?? "").replace(/\s+/g, " ").trim());
        return (words.find((part) => part !== "") ?? "").slice(0, 120);
    };
    return { ok: true, role: el.tagName.toLowerCase(), name: called(), sensitive };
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

// Counts as reading: it shows more of the page and changes nothing on it.
export const scrollPage = (direction: string, amount: number): { ok: boolean; message: string } => {
    const step = Math.round(window.innerHeight * 0.8) * Math.max(1, amount);
    const by = direction === "up" ? { top: -step } : direction === "left" ? { left: -step } : direction === "right" ? { left: step } : { top: step };
    window.scrollBy({ ...by, behavior: "instant" as ScrollBehavior });
    return { ok: true, message: `scrolled ${direction}` };
};
