// Clipped-background text paints only inside the padding box, so a descender below it is invisible unless
// `padding-block-end` buys room and a matching negative `margin-block-end` removes that room from layout. Finds
// every rule that paints letters that way — by the declaration, not by a list — and checks the pair is declared.
import { cssRules, stylesOf } from "./lib/css-rules.mjs";

// The declaration that turns a background into letters; the prefixed spelling alone does it in WebKit.
const CLIPPED = /(?:^|[\s;{])(?:-webkit-)?background-clip\s*:\s*text\s*(?:;|$)/;
// The room bought for the tails, and the takeback that keeps it out of layout.
const PADDING = /(?:padding-block-end|padding-bottom)\s*:/;
const TAKEBACK = /(?:margin-block-end|margin-bottom)\s*:\s*calc\(\s*-1\s*\*/;

const clippedLetters = (text, path) =>
    stylesOf(path, text)
        .flatMap(cssRules)
        .filter(({ body }) => CLIPPED.test(body))
        .flatMap(({ selector, body, index }) => [
            ...(PADDING.test(body) ? [] : [{ index, why: `\`${selector}\` paints its letters as a clipped background but declares no \`padding-block-end\`: descenders will not be painted` }]),
            ...(TAKEBACK.test(body) ? [] : [{ index, why: `\`${selector}\` has descender padding with no matching negative \`margin-block-end\`: the padding will show as a gap under every heading` }]),
        ]);

export const rules = [
    {
        id: "display",
        subjects: (path) => /\.(?:css|vue|astro|html)$/u.test(path),
        allow: false,
        find: clippedLetters,
        heading: `Clipped display type with no descender clearance. A letter's tail is either paid for in padding or it is not painted`,
    },
];
