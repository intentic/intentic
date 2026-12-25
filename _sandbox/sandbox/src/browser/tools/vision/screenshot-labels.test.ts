import { labelsOf, parseSnapshot } from "./screenshot-labels.js";

// What a numbered screenshot labels, read off @playwright/mcp's `boxes: true` snapshot as it prints one: interactive
// elements and pointer-cursor ones not inside another, only where the viewport and their iframes show them, elements
// inside an iframe placed by its origin until measured; and the labels painted onto the picture.

const SNAPSHOT = [
    "- generic [active] [ref=e1] [box=0,0,800,3000]:",
    "  - link \"Home\" [ref=e2] [cursor=pointer] [box=10,10,40,16]:",
    "    - img \"logo\" [ref=e3] [cursor=pointer] [box=10,10,16,16]",
    "    - /url: \"#home\"",
    // YAML single-quotes a key holding ": ", doubling its own quotes; the name inside is JSON.
    String.raw`  - 'button "Say \"hi\": it''s" [ref=e4] [box=60,10,80,20]'`,
    "  - generic [ref=e5] [cursor=pointer] [box=10,40,100,30]: Tile",
    "  - button \"Gone\" [disabled] [ref=e6] [box=150,10,50,20]",
    "  - heading \"Title\" [level=1] [ref=e7] [box=10,80,300,30]",
    "  - iframe [ref=e8] [box=100,200,200,100]:",
    "    - button \"Inner\" [ref=f1e2] [box=10,10,50,20]",
    "    - button \"Clipped\" [ref=f1e3] [box=10,150,50,20]",
    "  - button \"Below\" [ref=e9] [box=10,2500,50,20]",
    "  - button \"Half\" [ref=e10] [box=780,500,40,20]",
].join("\n");

const VIEWPORT = { width: 800, height: 600 };

test("a snapshot's lines become nodes placed in the page, named by their text when they have no name", () => {
    const nodes = parseSnapshot(SNAPSHOT);
    const quoted = nodes.find((node) => node.ref === "e4");
    expect(quoted?.name).toBe(`Say "hi": it's`);
    expect(nodes.find((node) => node.ref === "e5")?.name).toBe("Tile");
    // Inside the iframe, the frame's own viewport moved to where the iframe sits.
    const inner = nodes.find((node) => node.ref === "f1e2");
    expect(inner).toMatchObject({ box: { x: 110, y: 210, width: 50, height: 20 }, inFrame: true, clip: { x: 100, y: 200, width: 200, height: 100 } });
    expect(nodes.find((node) => node.ref === "e9")).toMatchObject({ inFrame: false, clip: undefined });
});

test("only what a person acts on and can see is labelled, numbered in document order, centred on its visible part", () => {
    const labels = labelsOf(parseSnapshot(SNAPSHOT), VIEWPORT);
    expect(labels.map((label) => `${label.number} ${label.role} ${label.ref}`)).toEqual([
        "1 link e2",
        "2 button e4",
        "3 generic e5",
        "4 button e6",
        "5 button f1e2",
        "6 button e10",
    ]);
    expect(labels[3]?.disabled).toBe(true);
    expect(labels[4]?.centre).toEqual({ x: 135, y: 220 });
    // Hanging off the right edge: only the part on the picture counts.
    expect(labels[5]).toMatchObject({ visible: { x: 780, y: 500, width: 20, height: 20 }, centre: { x: 790, y: 510 } });
});
