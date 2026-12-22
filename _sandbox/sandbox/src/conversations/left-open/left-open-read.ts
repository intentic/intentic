import { createHash } from "node:crypto";
import { oneLine } from "@intentic/base/one-line";

/* THE PART OF A CLOSING THAT SAYS SOMETHING WAS LEFT UNDONE, read without a model. It gates the `left-open` job (a turn
   whose closing names nothing open, with nothing open before it, asks no model at all) and is the whole account where
   no model is set for that job.

   Built against every closing in this workspace's history (2026-12-17 audit, conversation plate-8zb4: 7,400 turns): an
   agent says it in one of two shapes. A section under its own heading or bold lead ("## Not done", "**Still open:**",
   "Left for you:"), or a sentence inside some other paragraph ("Not done: input to the program…", "…needs a separate
   fix", "is a bigger piece of work"). Both are read; which of them is a skipped check rather than work is the job's to
   sort, not this file's. */

// Words a heading or a bold lead opens with when what follows is open work. Matched at the start of the lead, so
// "Remaining risk is low" in running prose does not open a section.
const LEAD =
    /^(?:still open|left open|left undone|left for (?:you|later|a follow[- ]?up)|not (?:yet )?(?:done|finished|fixed|implemented|addressed|built|wired|covered|included)|what(?:'s| is) (?:left|not done|still open|open)|what i (?:didn't|did not) (?:do|get to)|remaining(?: work| items| gaps)?|open (?:items?|questions?|points?|work)|follow[- ]?ups?|next steps?|deferred|known gaps?|gaps|unfinished|to ?do|still to do|needs you|waiting on you|for you to (?:do|decide))\b/iu;

// A heading, a bold lead on its own (`**Not done**`, `**Not done:**`), a bold lead opening a paragraph
// (`**Not done:** the shell…`), or a short plain label ending in a colon. Captures the lead's words.
const HEADING = /^\s*(?:#{1,6}\s+(.+?)\s*:?\s*$|\*\*([^*]{2,80}?):?\*\*:?(?:\s|$)|__([^_]{2,80}?):?__:?(?:\s|$)|([A-Z][\w' -]{2,40}):\s*$)/u;

// A sentence that says it, wherever it stands.
const SENTENCE =
    /\b(?:still open|left open|not done\b|not yet (?:done|wired|implemented|built|fixed|handled|covered)|didn't get to|did not get to|left (?:it |that |this |them )?for (?:a |another |the next )?(?:follow[- ]?up|later|separate|next)|needs? (?:a |its own )?separate (?:fix|change|pass|piece)|(?:a )?bigger piece of work|still (?:needs?|to be done|missing|unimplemented|not wired|broken|failing)|remains? (?:to be done|open|unfixed|unimplemented))/iu;

// A closing that says there is nothing: "Nothing is left open", "nothing remains", "No open items".
const NOTHING = /^\W*(?:nothing(?: is| was)?(?: left| still)?(?: open| to do| remains| outstanding| pending)|no (?:open|remaining|outstanding) (?:items|work|points))\b/iu;

// Where a closing's lines split into blocks: a heading or bold lead opens one, and a blank line ends a plain paragraph.
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+/u;

const leadOf = (line: string): string | undefined => {
    const match = HEADING.exec(line);
    return match === null ? undefined : (match[1] ?? match[2] ?? match[3] ?? match[4])?.trim();
};

// The closing as blocks: each heading or lead with what stands under it, each plain paragraph on its own. A lead on a
// line of its own ("## Not done") takes the first paragraph or list after it, and a list goes on through blank lines;
// prose after a blank line once the lead has words of its own ends it ("**Not done:** the shell…" then "Tests pass.").
const blocksOf = (closing: string): string[][] => {
    const blocks: string[][] = [];
    let current: string[] = [];
    let underLead = false;
    let hasBody = false;
    const close = (): void => {
        if (current.some((line) => line.trim() !== ``)) {
            blocks.push(current);
        }
        current = [];
    };
    for (const line of closing.split(`\n`)) {
        if (leadOf(line) !== undefined) {
            close();
            underLead = true;
            hasBody = line.replace(HEADING, ``).trim() !== ``;
            current.push(line);
            continue;
        }
        if (line.trim() === ``) {
            if (!underLead) {
                close();
            }
            current.push(line);
            continue;
        }
        if (underLead && hasBody && current.at(-1)?.trim() === `` && !LIST_ITEM.test(line)) {
            close();
            underLead = false;
        }
        hasBody = true;
        current.push(line);
    }
    close();
    return blocks;
};

/** The closing's own words about what it left undone, joined in order; undefined when it names none. */
export const leftOpenPart = (closing: string): string | undefined => {
    const found: string[] = [];
    for (const block of blocksOf(closing)) {
        const text = block.join(`\n`).trim();
        const lead = leadOf(block[0] ?? ``);
        if (lead !== undefined && LEAD.test(lead.replaceAll(/[*_`]/gu, ``))) {
            const body = block.slice(1).join(`\n`).trim();
            if (!NOTHING.test(body) && !NOTHING.test(text.replace(HEADING, ``))) {
                found.push(text);
            }
            continue;
        }
        // Each list item stands alone, so one sentence in a long list does not bring the whole list along.
        const pieces = block.some((line) => LIST_ITEM.test(line)) ? block : [text];
        for (const piece of pieces) {
            if (SENTENCE.test(piece) && !NOTHING.test(piece.replace(LIST_ITEM, ``))) {
                found.push(piece.trim());
            }
        }
    }
    // Uncut: what is made of it is cut instead (leftOpenLines), to MAX_ITEMS items of ITEM_CHARS. A part that names only
    // shipping names nothing.
    const part = found.join(`\n\n`);
    return leftOpenLines(part).length === 0 ? undefined : part;
};

// Finished work that only has to land, be committed or ship. Every piece of work here goes that way and its reader runs
// it, so an item saying so tells them nothing (the owner, 2026-12-22: of the items two days of closings were
// sorted into, two in five said only this). One sentence, opening on the step ("Commit and deploy the docs", "Landing, commit, rebuild") or
// saying it has not happened ("Nothing is committed"); one that carries a condition or an order is kept.
const STEP = String.raw`(?:commit|land|deploy|redeploy|push|merge)(?:t?ing)?`;
const SHIPS = [
    new RegExp(String.raw`^${STEP}(?:$|\s*,|\s+(?:and|or|the|it|this|these|those|your|all|changes?|[\w-]+['’]s)\b)`, `iu`),
    /^(?:rebuild|restart|update)(?:ing)? (?:(?:and|or) \w+ )?(?:the |your )?(?:sandbox|daemon|editor|app|image)(?:$| (?:so|to|for)\b)/iu,
    /^(?:nothing|none of (?:it|this)|it|this|all of (?:it|this))\b.{0,20}\b(?:committed|landed|landing|deployed|pushed|merged|released)\b/iu,
] as const;
const CONDITION = /\b(?:before|unless|if|whether|by hand|manually|conflicts?|breaking|into one)\b|[.!?]\s+\S/iu;

/** Whether an item says only that finished work is yet to be landed, committed or deployed. */
export const onlyShips = (text: string): boolean => !CONDITION.test(text) && SHIPS.some((form) => form.test(text.trim()));

// A lead of more words than this is a sentence, not a label.
const LABEL_WORDS = 4;

// One line per item, at most this long and this many: what a strip of them can show.
const ITEM_CHARS = 240;
export const MAX_ITEMS = 8;

const plain = (text: string): string =>
    text
        .replace(LIST_ITEM, ``)
        .replaceAll(/\*\*|__|`/gu, ``)
        .replaceAll(/\s+/gu, ` `)
        .trim();

/** The part as items with no model to sort them: each list item one, else each paragraph, heading lines dropped. */
export const leftOpenLines = (part: string): string[] => {
    const items: string[] = [];
    for (const paragraph of part.split(/\n\s*\n/u)) {
        const lines = paragraph.split(`\n`).filter((line) => line.trim() !== ``);
        const listed = lines.filter((line) => LIST_ITEM.test(line));
        if (listed.length > 0) {
            items.push(...listed.map(plain));
            continue;
        }
        // A lead that is only a label ("**Not done:**") goes, its words after it stay; a lead that is a sentence of its
        // own ("**Not done: input to the program.**") is the item.
        const first = lines[0] ?? ``;
        const lead = leadOf(first);
        const label = lead !== undefined && lead.split(/\s+/u).length <= LABEL_WORDS;
        const rest = label ? [first.replace(HEADING, ``), ...lines.slice(1)] : lines;
        const text = plain(rest.join(` `));
        if (text !== ``) {
            items.push(text);
        }
    }
    return items.filter((item) => item.length > 2 && !onlyShips(item)).slice(0, MAX_ITEMS).map((item) => oneLine(item, ITEM_CHARS));
};

/** An item's id: the same words name the same item, so a later turn re-listing it keeps what was set aside apart. */
export const leftOpenId = (text: string): string =>
    createHash(`sha256`).update(text.toLowerCase().replaceAll(/\W+/gu, ` `).trim()).digest(`hex`).slice(0, 10);
