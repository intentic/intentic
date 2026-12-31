// Fit-content pruning: scores every element on text/link density, tag kind, class/id smell and text mass; drops
// subtrees under the threshold. Ports crawl4ai's PruningContentFilter (Apache-2.0,
// https://github.com/unclecode/crawl4ai), same weights and threshold. One post-order pass memoizes lengths instead of
// re-serializing each node.
import { attr, type Element, isElement, isText, textOf } from "./dom.js";

// Never content; upstream's excluded_tags plus the invisible tags this parser still keeps.
const EXCLUDED = new Set(["nav", "footer", "header", "aside", "script", "style", "form", "iframe", "noscript", "template", "svg", "canvas"]);

// Class or id naming page chrome; upstream's negative_patterns, verbatim.
const NEGATIVE = /nav|footer|header|sidebar|ads|comment|promo|advert|social|share/i;

const TAG_WEIGHTS: Record<string, number> = {
    div: 0.5,
    p: 1.0,
    article: 1.5,
    section: 1.0,
    span: 0.3,
    li: 0.5,
    ul: 0.5,
    ol: 0.5,
    h1: 1.2,
    h2: 1.1,
    h3: 1.0,
    h4: 0.9,
    h5: 0.8,
    h6: 0.7,
};

const WEIGHTS = { textDensity: 0.4, linkDensity: 0.2, tagWeight: 0.2, classIdWeight: 0.1, textLength: 0.1 };

// Composite-score floor an element must clear to survive. Upstream default.
const DEFAULT_THRESHOLD = 0.48;

interface Mass {
    readonly textLen: number;
    readonly markupLen: number;
    readonly linkTextLen: number;
}

/** Prunes in place under `body`; returns the fraction of text mass removed, for the capsule's honesty line. */
export const pruneTree = (body: Element, threshold = DEFAULT_THRESHOLD): number => {
    const before = textOf(body).length;
    stripExcluded(body);
    const masses = new Map<Element, Mass>();
    weigh(body, masses);
    pruneChildren(body, threshold, masses);
    const after = textOf(body).length;
    return before === 0 ? 0 : (before - after) / before;
};

// In-place compaction avoids O(K^2) indexOf+splice per removed element on wide containers.
const stripExcluded = (el: Element): void => {
    let kept = 0;
    for (let i = 0; i < el.childNodes.length; i += 1) {
        const child = el.childNodes[i]!;
        if (isElement(child)) {
            if (EXCLUDED.has(child.tagName)) {
                continue;
            }
            stripExcluded(child);
        }
        el.childNodes[kept] = child;
        kept += 1;
    }
    el.childNodes.length = kept;
};

// One post-order pass computes text mass, approximate markup length, and direct <a> text length per element: the
// score's three inputs.
const weigh = (el: Element, memo: Map<Element, Mass>): Mass => {
    let textLen = 0;
    let markupLen = 0;
    let linkTextLen = 0;
    for (const child of el.childNodes) {
        if (isText(child)) {
            const trimmed = child.value.trim();
            textLen += trimmed.length;
            markupLen += trimmed.length;
        } else if (isElement(child)) {
            const mass = weigh(child, memo);
            textLen += mass.textLen;
            markupLen += mass.markupLen;
            if (child.tagName === "a") {
                linkTextLen += textOf(child).length;
            }
        }
    }
    // A code block is all content however many highlighter spans carry it: its inner markup would read as chrome and
    // sink every wrapper around it, so only the <pre>'s own tags count against it.
    if (el.tagName === "pre") {
        markupLen = textLen;
    }
    // <tag attrs></tag> overhead: 2 brackets + name, twice, plus each attribute's name="value".
    markupLen += 2 * (el.tagName.length + 2) + el.attrs.reduce((sum, a) => sum + a.name.length + a.value.length + 4, 0);
    const mass = { textLen, markupLen, linkTextLen };
    memo.set(el, mass);
    return mass;
};

const pruneChildren = (el: Element, threshold: number, masses: Map<Element, Mass>): void => {
    let kept = 0;
    for (let i = 0; i < el.childNodes.length; i += 1) {
        const child = el.childNodes[i]!;
        if (isElement(child)) {
            if (compositeScore(child, masses) < threshold) {
                continue;
            }
            // Inside a code block every token span scores as chrome; dropping one silently rewrites the code.
            if (child.tagName !== "pre") {
                pruneChildren(child, threshold, masses);
            }
        }
        el.childNodes[kept] = child;
        kept += 1;
    }
    el.childNodes.length = kept;
};

const compositeScore = (el: Element, masses: Map<Element, Mass>): number => {
    const mass = masses.get(el) ?? { textLen: 0, markupLen: 0, linkTextLen: 0 };
    const textDensity = mass.markupLen > 0 ? mass.textLen / mass.markupLen : 0;
    const linkDensity = 1 - (mass.textLen > 0 ? mass.linkTextLen / mass.textLen : 0);
    const tagWeight = TAG_WEIGHTS[el.tagName] ?? 0.5;
    const classId = attr(el, "class") ?? "";
    const id = attr(el, "id") ?? "";
    const classIdScore = (NEGATIVE.test(classId) ? -0.5 : 0) + (NEGATIVE.test(id) ? -0.5 : 0);
    const score =
        WEIGHTS.textDensity * textDensity +
        WEIGHTS.linkDensity * linkDensity +
        WEIGHTS.tagWeight * tagWeight +
        WEIGHTS.classIdWeight * Math.max(0, classIdScore) +
        WEIGHTS.textLength * Math.log(mass.textLen + 1);
    return score / (WEIGHTS.textDensity + WEIGHTS.linkDensity + WEIGHTS.tagWeight + WEIGHTS.classIdWeight + WEIGHTS.textLength);
};
