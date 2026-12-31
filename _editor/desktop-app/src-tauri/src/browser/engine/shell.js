// WHAT CAN BE PRESSED IN A PAGE OF THE APP'S OWN (by_device.rs `shell`): each control that is seen, by its role,
// its name and where it stands, in the page's CSS pixels. Only read here: what is pressed is pressed on the screen.
//
// The Agents card is left out ([data-agents]): what it asks is the person's to answer, and no agent finds its buttons here.
(() => {
    const KINDS = [
        ["edit", `textarea, input:not([type]), [role="textbox"], [role="searchbox"], [contenteditable=""], [contenteditable="true"]`],
        ["edit", ["text", "search", "url", "email", "password", "tel", "number"].map((type) => `input[type="${type}"]`).join(",")],
        ["combo box", `select, [role="combobox"]`],
        ["check box", `input[type="checkbox"], [role="checkbox"], [role="switch"], [role="menuitemcheckbox"]`],
        ["radio button", `input[type="radio"], [role="radio"], [role="menuitemradio"]`],
        ["slider", `input[type="range"], [role="slider"]`],
        ["tab item", `[role="tab"]`],
        ["menu item", `[role="menuitem"]`],
        ["list item", `[role="option"]`],
        ["tree item", `[role="treeitem"]`],
        ["hyperlink", `a[href], [role="link"]`],
        ["button", `button, summary, input[type="button"], input[type="submit"], input[type="color"], input[type="file"], [role="button"]`],
    ];
    const kindOf = (element) => KINDS.find(([, of]) => element.matches(of))?.[0];
    const plain = (text) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
    const nameOf = (element) => {
        const by = element.getAttribute("aria-labelledby")?.split(/\s+/).map((id) => document.getElementById(id)?.textContent) ?? [];
        const said = [
            by.join(" "),
            element.getAttribute("aria-label"),
            [...(element.labels ?? [])].map((label) => label.textContent).join(" "),
            element.matches("input, textarea, select") ? "" : element.innerText,
            element.getAttribute("title"),
            element.getAttribute("placeholder"),
            element.querySelector("img[alt]")?.alt,
        ];
        return said.map(plain).find((name) => name !== "") ?? "";
    };
    const isOn = (element) => element.checked ?? element.getAttribute("aria-checked") === "true";
    const valueOf = (element, kind) => {
        if (kind === "check box" || kind === "radio button") {
            return isOn(element) ? "on" : "off";
        }
        if (kind === "tab item" || kind === "list item") {
            return element.getAttribute("aria-selected") === "true" ? "selected" : undefined;
        }
        if (element.matches("select")) {
            return plain(element.selectedOptions[0]?.textContent);
        }
        if (kind === "slider") {
            return element.getAttribute("aria-valuetext") ?? element.getAttribute("aria-valuenow") ?? element.value;
        }
        if (kind !== "edit" || element.type === "password") {
            return undefined;
        }
        return plain(element.value ?? element.textContent);
    };
    const actsOf = (element, kind) => {
        const open = element.getAttribute("aria-expanded");
        if (kind === "edit") {
            return element.readOnly ? ["focus"] : ["set_value", "focus"];
        }
        if (kind === "check box") {
            return ["toggle"];
        }
        if (["radio button", "tab item", "list item"].includes(kind)) {
            return ["select"];
        }
        return open === null ? ["invoke"] : ["invoke", open === "true" ? "collapse" : "expand"];
    };
    // Where of it can be pressed: nothing where something else lies over its middle, or it is scrolled away.
    const seen = (element) => {
        const box = element.getBoundingClientRect();
        const [left, top] = [Math.max(box.left, 0), Math.max(box.top, 0)];
        const [width, height] = [Math.min(box.right, innerWidth) - left, Math.min(box.bottom, innerHeight) - top];
        if (width < 1 || height < 1) {
            return undefined;
        }
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        const own = hit !== null && (element.contains(hit) || [...(element.labels ?? [])].some((label) => label.contains(hit)));
        return own ? { x: left, y: top, width, height } : undefined;
    };
    // The same element is the same number for as long as this document is there.
    const known = (window[Symbol.for("intentic.shell")] ??= { of: performance.timeOrigin.toString(36).replace(".", ""), last: 0, ids: new WeakMap() });
    const idOf = (element) => {
        if (!known.ids.has(element)) {
            known.ids.set(element, (known.last += 1));
        }
        return `${known.of}-${known.ids.get(element)}`;
    };
    const elements = [];
    for (const element of document.querySelectorAll(KINDS.map(([, of]) => of).join(","))) {
        const kind = kindOf(element);
        const at = element.closest("[data-agents]") === null ? seen(element) : undefined;
        if (kind !== undefined && at !== undefined) {
            const value = valueOf(element, kind);
            elements.push({
                id: idOf(element),
                role: kind,
                name: nameOf(element),
                ...(value === undefined ? {} : { value }),
                ...at,
                enabled: !element.matches(`:disabled, [aria-disabled="true"], [aria-disabled="true"] *`),
                focused: element === document.activeElement,
                actions: actsOf(element, kind),
            });
        }
    }
    return { width: innerWidth, height: innerHeight, elements };
})()
