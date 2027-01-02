// What the article wears, on paper and as a web page: one type scale, black on white, a prompt on a tint so the eye finds
// where each answer starts. Strings, not a stylesheet: a file has to carry its own, and the paper is sealed off from the
// page's (paper.ts).

const TYPE = `
article { font: 400 1em/1.6 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; color: var(--ink); overflow-wrap: anywhere; }
article * { box-sizing: border-box; }
h1, h2, h3, h4, h5, h6 { margin: 1.4em 0 .5em; line-height: 1.3; font-weight: 650; text-wrap: balance; }
h1 { font-size: 1.35em; } h2 { font-size: 1.2em; } h3 { font-size: 1.08em; } h4, h5, h6 { font-size: 1em; }
header { margin-bottom: 2em; }
header h1 { margin: 0; font-size: 1.75em; letter-spacing: -.01em; }
p, ul, ol, pre, table, blockquote { margin: 0 0 .8em; }
ul, ol { padding-left: 1.6em; } li { margin: .2em 0; } li > :is(ul, ol) { margin: .2em 0; }
li:has(> input) { list-style: none; } li > input { margin: 0 .5em 0 -1.3em; }
hr { border: 0; border-top: 1px solid var(--line); margin: 1.6em 0; }
blockquote { padding-left: 1em; border-left: 3px solid var(--line); color: var(--soft); }
a { color: var(--link); text-decoration: underline; text-underline-offset: .15em; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; font-size: .86em; }
:not(pre) > code { padding: .1em .35em; border-radius: .3em; background: var(--tint); }
pre { padding: .8em 1em; border: 1px solid var(--line); border-radius: .5em; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
pre code { font-size: 1em; }
table { border-collapse: collapse; font-size: .93em; }
th, td { padding: .35em .8em; border: 1px solid var(--line); text-align: left; vertical-align: top; }
th { background: var(--tint); font-weight: 600; }
[align="right"] { text-align: right; font-variant-numeric: tabular-nums; } [align="center"] { text-align: center; }
.facts, .aside, time, .step-line small { color: var(--soft); font-size: .86em; }
.facts { margin: .4em 0 0; }
.who { margin: 0 0 .3em; font-size: .86em; }
time { font-weight: 400; margin-left: .4em; font-size: 1em; }
section { margin: 0 0 1.6em; }
section > :last-child, .words > :last-child { margin-bottom: 0; }
.words { margin-bottom: .8em; }
.words > :first-child { margin-top: 0; }
.user, .sandbox { padding: .8em 1.1em; border-radius: .7em; background: var(--tint); }
.typed p { white-space: pre-wrap; }
.step { margin: 0 0 .7em; padding-left: .9em; border-left: 2px solid var(--line); font-size: .92em; }
.step-line { margin: 0 0 .3em; } .step-held > :last-child { margin-bottom: 0; }
.step[data-depth="1"] { margin-left: 1.2em; } .step[data-depth="2"] { margin-left: 2.4em; } .step[data-depth="3"] { margin-left: 3.6em; }
.pictures { margin: 0 0 .8em; } .pictures img { display: block; max-width: 100%; max-height: 32em; border: 1px solid var(--line); border-radius: .4em; }
.several { display: grid; grid-template-columns: 1fr 1fr; gap: .7em; align-items: start; }
.page { margin: 0 0 .8em; } .page iframe { display: block; width: 100%; border: 0; } .page .aside { margin: .3em 0 0; }
.contents { margin: 0 0 2em; } .contents ol { margin: 0; } .contents a { color: inherit; text-decoration: none; }
.contents li { margin: .15em 0; } .contents li::marker { color: var(--soft); font-variant-numeric: tabular-nums; }
`;

const BACKGROUND = { light: `#fff`, dark: `#151311` };
const LIGHT = `--ink: #1c1b1a; --soft: #6b6762; --line: #dedad4; --tint: #f4f1ec; --link: #9a4d0e;`;
const DARK = `--ink: #e9e6e1; --soft: #a19b93; --line: #37342f; --tint: #25221e; --link: #e9a15f;`;

/** The web page's: a column to read, in the reader's own light or dark. */
export const PAGE_DRESS = `:root { color-scheme: light dark; ${LIGHT} background: ${BACKGROUND.light}; }
body { margin: 0; padding: 3rem 1.25rem 6rem; } article { max-width: 46rem; margin: 0 auto; }
.contents a:hover { text-decoration: underline; } section { scroll-margin-top: 1rem; }
@media (prefers-color-scheme: dark) {
:root { ${DARK} background: ${BACKGROUND.dark}; }
pre [style*="--shiki-dark"] { color: var(--shiki-dark) !important; }
}
@media print { body { padding: 0; font-size: 10pt; } article { max-width: none; } :root { ${LIGHT} background: ${BACKGROUND.light}; } }
${TYPE}`;

/** For the head of a page the agent showed: it stands on the document's own background, and a printer that saves on ink
 *  still draws its bars. Ahead of the page's own style, which wins. */
export const FRAMED_DRESS = `<style>:root { --background: ${BACKGROUND.light}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
@media screen and (prefers-color-scheme: dark) { :root { --background: ${BACKGROUND.dark}; } }</style>`;

/** The paper's: never a line of an answer lost at a page's end, nothing that stands whole cut in two where it fits on one. */
export const PAPER_DRESS = `:host { all: initial; display: block; }
article { ${LIGHT} color-scheme: light; font-size: 10pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
p, li { orphans: 3; widows: 3; }
h1, h2, h3, h4, h5, h6, .who, .step-line { break-after: avoid; }
img, tr, iframe { break-inside: avoid; }
pre, .user, .sandbox { -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.pictures img { max-height: 20cm; }
thead { display: table-header-group; }
${TYPE}`;
