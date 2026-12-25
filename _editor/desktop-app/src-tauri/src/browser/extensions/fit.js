// How large the panel's page is, once that is none of the sizes it `had` and is to stay at: as wide as what is in it unless
// it says itself, as Chrome lays one out.
const root = document.documentElement;
if (!root.hasAttribute("data-intentic-panel")) {
    root.setAttribute("data-intentic-panel", "");
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
        `:root { width: max-content !important; min-width: 0 !important; max-width: 800px !important; }
         :root::after { content: ""; position: fixed; inset: 0; border: 1px solid rgb(128 128 128 / 0.4); pointer-events: none; z-index: 2147483647; }`,
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
}
const clamp = (value, most) => Math.min(Math.max(Math.ceil(value), 25), most);
const measured = () => {
    const box = root.getBoundingClientRect();
    const size = [clamp(box.width, 800), clamp(Math.max(box.height, document.body?.scrollHeight ?? 0), 600)];
    return had.some((one) => one !== null && size[0] === one[0] && size[1] === one[1]) ? undefined : JSON.stringify(size);
};
return (
    measured() ??
    (await new Promise((resolve) => {
        const parts = new WeakSet();
        const boxes = new ResizeObserver(() => look());
        const changes = new MutationObserver(() => look());
        const look = () => {
            const size = measured();
            if (size !== undefined) {
                boxes.disconnect();
                changes.disconnect();
                document.removeEventListener("load", look, true);
                resolve(size);
                return;
            }
            // What stands in the body too: it may outgrow a body of a fixed height, whose own box says nothing of it.
            for (const part of [root, document.body, ...(document.body?.children ?? [])]) {
                if (part && !parts.has(part)) {
                    parts.add(part);
                    boxes.observe(part);
                }
            }
        };
        changes.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
        document.addEventListener("load", look, true);
        look();
    }))
);
