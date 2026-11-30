import { changeLines } from "./snapshot-changes.js";
import { parseSnapshot } from "./snapshot-tree.js";
import { snapshotView } from "./snapshot-views.js";

// The parser, views and change summary over snapshot text shaped as playwright-core 1.64 prints it (renderAriaSnapshotAsYaml):
// quoted keys and values, props, a native select's ref-less options, frames.

const PAGE = [
    "- generic [active] [ref=e1]:",
    "  - heading \"Order\" [level=1] [ref=e2]",
    "  - 'link \"Terms: read them\" [ref=e3] [cursor=pointer]':",
    "    - /url: /terms",
    "  - paragraph [ref=e4]: \"Total: 42 EUR\"",
    "  - link [ref=e5] [cursor=pointer]:",
    "    - /url: /home",
    "    - img \"Home\" [ref=e6]",
    "  - combobox \"Country\" [ref=e7]:",
    ...Array.from({ length: 20 }, (_, index) => `    - option "Country ${index}"${index === 13 ? " [selected]" : ""}`),
    "  - iframe [ref=e8]:",
    "    - button \"Pay\" [ref=f1e2]",
].join("\n");

test("a snapshot's lines are read back with their quoted keys, escaped values, props and frames", () => {
    const snapshot = parseSnapshot(PAGE);
    expect(snapshot.byRef.get("e3")).toMatchObject({ role: "link", name: "Terms: read them", pointer: true });
    expect(snapshot.byRef.get("e4")).toMatchObject({ role: "paragraph", value: "Total: 42 EUR" });
    expect(snapshot.byRef.get("e1")?.attrs).toEqual(["active"]);
    expect(snapshot.byRef.get("f1e2")?.parent).toBe(snapshot.byRef.get("e8")?.index);
    expect(snapshot.nodes.find((node) => node.kind === "prop")).toMatchObject({ role: "url", value: "/terms" });
});

test("the interactive form keeps controls, headings and frames, names an unnamed link, and counts a long select's options", () => {
    const { yaml } = snapshotView(PAGE, { mode: "interactive", query: undefined, maxChars: undefined });
    expect(yaml.split("\n")).toEqual([
        '- heading "Order" [level=1] [ref=e2]',
        '- link "Terms: read them" [ref=e3]',
        '- link [ref=e5] # img "Home"',
        "  - /url: /home",
        '- combobox "Country" [ref=e7]',
        '  - option "Country 0"',
        '  - option "Country 1"',
        '  - option "Country 2"',
        '  - option "Country 3"',
        '  - option "Country 4"',
        '  - option "Country 13" [selected]',
        '  - # 14 more options: browser_snapshot target "e7" lists them',
        "- iframe [ref=e8]",
        '  - button "Pay" [ref=f1e2]',
    ]);
});

test("a query keeps matches under their ancestors, in the full tree or the interactive form", () => {
    const full = snapshotView(PAGE, { mode: undefined, query: "total|pay", maxChars: undefined });
    expect(full.yaml.split("\n")).toEqual(['- paragraph [ref=e4]: "Total: 42 EUR"', "- iframe [ref=e8]:", '  - button "Pay" [ref=f1e2]']);
    const interactive = snapshotView(PAGE, { mode: "interactive", query: "TERMS", maxChars: undefined });
    expect(interactive.yaml).toBe('- link "Terms: read them" [ref=e3]');
});

test("a plain snapshot under the budget comes back untouched", () => {
    expect(snapshotView(PAGE, { mode: undefined, query: undefined, maxChars: undefined })).toEqual({ yaml: PAGE, note: undefined });
});

const state = (yaml: string, title = "Shop", url = "http://127.0.0.1/shop") => ({ url, title, snapshot: parseSnapshot(yaml) });

test("an element re-rendered under a new ref is named once, not reported as gone and new", () => {
    const before = state(['- generic [ref=e1]:', '  - button "Save" [ref=e2]', '  - textbox "Name" [ref=e3]'].join("\n"));
    const after = state(['- generic [ref=e1]:', '  - button "Save" [ref=e9]', '  - textbox "Name" [ref=e3]: Ada'].join("\n"));
    const lines = changeLines({ before, after, tabNote: undefined, fullFile: undefined });
    expect(lines).toContain('- Re-rendered with new refs, content unchanged (1): button "Save" e2→e9. Use the new refs.');
    expect(lines).toContain('  - textbox "Name" [ref=e3]: "" → "Ada"');
    expect(lines.join("\n")).not.toContain("Appeared");
});

test("a state gained, a name and a select's chosen option come back in the element's own terms", () => {
    const before = state(['- checkbox "Agree" [ref=e2]', '- button "Count" [ref=e3]', '- combobox "Size" [ref=e4]:', '  - option "S" [selected]', '  - option "M"'].join("\n"));
    const after = state(['- checkbox "Agree" [checked] [ref=e2]', '- button "Clicked 1" [ref=e3]', '- combobox "Size" [ref=e4]:', '  - option "S"', '  - option "M" [selected]'].join("\n"));
    expect(changeLines({ before, after, tabNote: undefined, fullFile: undefined })).toEqual([
        "- Changed:",
        '  - checkbox "Agree" [checked] [ref=e2]: now [checked]',
        '  - button "Clicked 1" [ref=e3]: name "Count" → "Clicked 1"',
        '  - combobox "Size" [ref=e4]: selected "M" (was "S")',
    ]);
});

test("no shared ref is a new page, outlined by what can be acted on", () => {
    const before = state('- button "Next" [ref=e2]');
    const after = state(['- heading "Step 2" [level=1] [ref=f1e2]', '- button "Back" [ref=f1e3]'].join("\n"), "Step 2", "http://127.0.0.1/step2");
    expect(changeLines({ before, after, tabNote: undefined, fullFile: "/tmp/page.yml" })).toEqual([
        '- New page: "Step 2" at http://127.0.0.1/step2 (was http://127.0.0.1/shop)',
        "- What can be acted on:",
        '  - heading "Step 2" [level=1] [ref=f1e2]',
        '  - button "Back" [ref=f1e3]',
        "Full snapshot: /tmp/page.yml",
    ]);
});
