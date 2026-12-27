// @ts-check
// The card a benchmark page is shared with: its claim, its figure, ADEMark's field with intentic lit in it, and the
// signature that says whose numbers these are. Drawn from the figures the page hands over in its `intentic:og-card`
// meta (site-content/benchmarks.ts, `BenchCard`), so the card can only say what the page says.
//
// It wears the site's look like every other card (scripts/look.mjs), its sky dimmed under the figures, with a display face for
// the claim and the chart's marks the page uses: intentic in ember, Claude Code alone in lapis with its rule down the plot,
// the field in stone. A thumbnail in a feed is about 500px wide, so the figure and the lit bar carry the card at that
// size, and the names and values are for the reader who opens it.

import { z } from "zod";
import { colour, wash } from "./look.mjs";

/**
 * @typedef {import("@intentic/astro-integrations/og-images").OgNode} OgNode
 * @typedef {import("@intentic/site-content/benchmarks").BenchCard} BenchCard
 */

/**
 * The card's figures as the page wrote them. og-template.mjs parses a page's `card` with it where the JSON arrives, so a
 * card is drawn from a `BenchCard` or the build fails: shipping the product card in its place would hide the mistake.
 * @type {z.ZodType<BenchCard>}
 */
export const BENCH_CARD = z.object({
    kind: z.literal("bench"),
    eyebrow: z.string(),
    figures: z.array(z.object({ value: z.string(), label: z.string().optional() })).min(1),
    claim: z.string(),
    placing: z.string().optional(),
    chart: z.object({
        title: z.string(),
        note: z.string(),
        bars: z.array(z.object({ name: z.string(), value: z.string(), share: z.number(), kind: z.enum(["ours", "control", "field"]) })),
        ref: z.number(),
    }),
    signature: z.object({ url: z.string(), note: z.string() }),
});

// The tokens the page's own chart reads (FieldChart.astro).
const CANVAS = colour("--color-canvas");
const LINE = colour("--color-line-strong");
const INK = colour("--color-content");
const MUTED = colour("--color-muted");
const GOLD = colour("--color-gold-bright");
const EMBER = colour("--color-primary-500");
const LAPIS = colour("--series-4");
const STONE = colour("--color-subtle");
const OURS_WASH = wash("--color-primary-500", 0.09);

const WIDTH = 1200;
const HEIGHT = 628;
const PAD_X = 64;
const CLAIM_W = 452;
const GAP = 56;
const CHART_W = WIDTH - 2 * PAD_X - CLAIM_W - GAP;
const NAME_W = 150;
const VALUE_W = 64;
const CELL_GAP = 12;
const TRACK_W = CHART_W - NAME_W - VALUE_W - 2 * CELL_GAP;
const ROW_H = 23;

/** @type {Record<BenchCard["chart"]["bars"][number]["kind"], string>} */
const MARK = { ours: EMBER, control: LAPIS, field: STONE };

/**
 * @param {Record<string, string | number>} style
 * @param {string | OgNode[]} children
 * @returns {OgNode}
 */
const box = (style, children) => ({ type: "div", props: { style, children } });

/**
 * @param {string} src
 * @param {Record<string, string | number>} style
 * @returns {OgNode}
 */
const img = (src, style) => ({ type: "img", props: { src, style } });

/** @param {BenchCard["chart"]} chart */
function chartNode(chart) {
    const plotH = chart.bars.length * ROW_H;
    const refX = NAME_W + CELL_GAP + chart.ref * TRACK_W;
    const rows = chart.bars.map((bar) => {
        const lit = bar.kind !== "field";
        return box(
            {
                display: "flex",
                alignItems: "center",
                height: ROW_H,
                fontSize: 15,
                background: bar.kind === "ours" ? OURS_WASH : "transparent",
            },
            [
                box({ display: "flex", width: NAME_W, paddingLeft: 6, color: lit ? INK : MUTED, fontWeight: lit ? 700 : 400 }, bar.name),
                box({ display: "flex", width: TRACK_W, marginLeft: CELL_GAP, height: ROW_H, alignItems: "center" }, [
                    box(
                        {
                            display: "flex",
                            width: Math.max(2, bar.share * TRACK_W),
                            height: bar.kind === "ours" ? 13 : 9,
                            background: MARK[bar.kind],
                            opacity: bar.kind === "field" ? 0.8 : 1,
                        },
                        [],
                    ),
                ]),
                box(
                    {
                        display: "flex",
                        justifyContent: "flex-end",
                        width: VALUE_W,
                        marginLeft: CELL_GAP,
                        paddingRight: 6,
                        color: lit ? INK : MUTED,
                        fontWeight: lit ? 700 : 400,
                    },
                    bar.value,
                ),
            ],
        );
    });
    return box({ display: "flex", flexDirection: "column", width: CHART_W }, [
        box({ display: "flex", alignItems: "baseline", marginBottom: 12 }, [
            box({ fontFamily: "Lora", fontSize: 22, color: INK }, chart.title),
            box({ fontSize: 13, color: MUTED, letterSpacing: 1.6, textTransform: "uppercase", marginLeft: 12 }, chart.note),
        ]),
        box({ display: "flex", flexDirection: "column", position: "relative", height: plotH }, [
            // Claude Code alone's value as a rule down the plot, so every bar reads as more or less than it.
            box({ display: "flex", position: "absolute", left: refX, top: 0, width: 1, height: plotH, background: LAPIS, opacity: 0.55 }, []),
            ...rows,
        ]),
    ]);
}

/** @param {BenchCard} card */
function claimNode(card) {
    const [only] = card.figures;
    if (card.figures.length === 1 && only !== undefined) {
        return box({ display: "flex", flexDirection: "column", width: CLAIM_W }, [
            box({ fontFamily: "Lora", fontWeight: 500, fontSize: 176, lineHeight: 0.92, letterSpacing: -6, color: INK, marginLeft: -6 }, only.value),
            // satori cannot measure text, so a longer claim steps down rather than leaving its last word on a line alone.
            box({ fontFamily: "Lora", fontSize: card.claim.length <= 42 ? 40 : 34, lineHeight: 1.16, color: INK, marginTop: 18 }, card.claim),
            ...(card.placing === undefined ? [] : [box({ fontSize: 21, lineHeight: 1.4, color: MUTED, marginTop: 22 }, card.placing)]),
        ]);
    }
    return box({ display: "flex", flexDirection: "column", width: CLAIM_W }, [
        box({ fontFamily: "Lora", fontSize: 46, lineHeight: 1.12, color: INK }, card.claim),
        box(
            { display: "flex", flexDirection: "column", marginTop: 26, borderTop: `1px solid ${LINE}` },
            card.figures.map((figure) =>
                box({ display: "flex", alignItems: "center", paddingTop: 9, paddingBottom: 9, borderBottom: `1px solid ${LINE}` }, [
                    box({ display: "flex", width: 132, fontFamily: "Lora", fontWeight: 500, fontSize: 46, lineHeight: 1, color: INK }, figure.value),
                    box({ fontSize: 20, color: MUTED }, figure.label ?? ""),
                ]),
            ),
        ),
    ]);
}

/**
 * @param {BenchCard} card
 * @param {{ mark: string | undefined, sky: string | undefined }} pictures the lotus and the dimmed sky, as data URIs
 * @returns {OgNode}
 */
export function benchCard(card, { mark, sky }) {
    return box(
        {
            position: "relative",
            width: WIDTH,
            height: HEIGHT,
            display: "flex",
            flexDirection: "column",
            background: CANVAS,
            padding: `48px ${PAD_X}px 0 ${PAD_X}px`,
            color: INK,
            fontFamily: "Inter",
        },
        [
            ...(sky === undefined ? [] : [img(sky, { position: "absolute", left: 0, top: 0, width: WIDTH, height: HEIGHT })]),
            box({ display: "flex", alignItems: "center", width: "100%" }, [
                ...(mark === undefined ? [] : [img(mark, { width: 36, height: 36, borderRadius: 9, marginRight: 13 })]),
                box({ fontSize: 28, fontWeight: 700, letterSpacing: -0.4 }, "intentic"),
                box({ marginLeft: "auto", fontSize: 18, color: GOLD, fontWeight: 700, letterSpacing: 2.6, textTransform: "uppercase" }, card.eyebrow),
            ]),
            box({ display: "flex", marginTop: 38, width: "100%" }, [
                claimNode(card),
                box({ display: "flex", marginLeft: GAP }, [chartNode(card.chart)]),
            ]),
            box(
                {
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    marginTop: "auto",
                    height: 66,
                    borderTop: `1px solid ${LINE}`,
                    fontSize: 17,
                },
                [box({ fontWeight: 700, color: GOLD }, card.signature.url), box({ color: MUTED }, card.signature.note)],
            ),
        ],
    );
}
