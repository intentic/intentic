import { createHash } from "node:crypto";
import { describeElement, parseUiDump, parseWmSize, phoneElements } from "./android-parse.js";

const buildLargeDump = (): string => {
    const cards: string[] = [];
    // 20 clickable cards, each holding 40 visible TextViews (50 nodes with XML entities, 800+ nodes total),
    // nested inside a clickable container to exercise bounded content-label traversal.
    for (let card = 0; card < 20; card += 1) {
        const y0 = card * 200;
        const rows: string[] = [];
        for (let row = 0; row < 40; row += 1) {
            const ry = y0 + row * 4;
            const text =
                row === 0
                    ? `Card ${card} &amp; &#x2011; &quot;Title&quot;`
                    : row === 1
                      ? `Subtitle ${card} &lt;info&gt;`
                      : `Row ${card}-${row} item detail`;
            rows.push(
                `<node index="${row}" text="${text}" resource-id="com.example.app:id/row_${card}_${row}" class="android.widget.TextView" package="com.example.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[16,${ry}][1064,${ry + 4}]" />`,
            );
        }
        cards.push(
            `<node index="${card}" text="" resource-id="com.example.app:id/card_${card}" class="android.widget.LinearLayout" package="com.example.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="true" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,${y0}][1080,${y0 + 190}]">${rows.join("")}</node>`,
        );
    }
    return `UI hierchary dumped to: /dev/tty\n<?xml version='1.0' encoding='UTF-8' standalone='yes' ?><hierarchy rotation="0"><node index="0" text="" resource-id="com.example.app:id/list" class="androidx.recyclerview.widget.RecyclerView" package="com.example.app" content-desc="" checkable="false" checked="false" clickable="false" enabled="true" focusable="true" focused="false" scrollable="true" long-clickable="false" password="false" selected="false" bounds="[0,0][1080,4000]"><node index="0" text="" resource-id="" class="android.widget.FrameLayout" package="com.example.app" content-desc="" checkable="false" checked="false" clickable="true" enabled="true" focusable="false" focused="false" scrollable="false" long-clickable="false" password="false" selected="false" bounds="[0,0][1080,4000]">${cards.join("")}</node></node></hierarchy>`;
};

test("parsing a large uiautomator dump and listing elements avoids per-node matchAll/replace scans and unbounded subtree walks", () => {
    const xml = buildLargeDump();
    const matchAllSpy = jest.spyOn(String.prototype, "matchAll");
    const replaceSpy = jest.spyOn(String.prototype, "replace");
    try {
        const hierarchy = parseUiDump(xml);
        const parseRegexOps = matchAllSpy.mock.calls.length + replaceSpy.mock.calls.length;
        expect(hierarchy.rotation).toBe(0);
        expect(hierarchy.nodes).toHaveLength(822);

        // Count node.text reads during phoneElements to catch unbounded recursive subtree traversal.
        let textReads = 0;
        const trackedNodes = hierarchy.nodes.map((node) => {
            const rawText = node.text;
            return {
                ...node,
                get text() {
                    textReads += 1;
                    return rawText;
                },
            };
        });
        const listed = phoneElements({ rotation: hierarchy.rotation, nodes: trackedNodes }, undefined);
        const queried = phoneElements(hierarchy, "subtitle 12");

        const sizes = Array.from({ length: 50 }, (_, i) =>
            parseWmSize(i % 2 === 0 ? "Physical size: 1440x3120\nOverride size: 1080x2340\n" : "Physical size: 1080x2400\n"),
        );

        const lines = listed.elements.map((el) => describeElement(el, el.center));
        const digest = createHash("sha256")
            .update(JSON.stringify({ total: listed.total, lines, queried: queried.elements.map((el) => el.label), sizes: sizes.slice(0, 2) }))
            .digest("hex")
            .slice(0, 16);

        expect(listed.total).toBe(762);
        expect(listed.elements).toHaveLength(150);
        expect(queried.elements.map((el) => el.label)).toEqual(["Subtitle 12 <info>"]);

        const measured = parseRegexOps + textReads;
        const result = `${hierarchy.nodes.length}/${listed.total}/${listed.elements.length}/${digest}`;
        if (process.env["INTENTIC_PERF_PROBE"]) {
            process.stdout.write(`PERF machine-android-ui ${measured} ${result}\n`);
        } else {
            expect(measured).toBeLessThanOrEqual(1_076);
        }
    } finally {
        matchAllSpy.mockRestore();
        replaceSpy.mockRestore();
    }
});
