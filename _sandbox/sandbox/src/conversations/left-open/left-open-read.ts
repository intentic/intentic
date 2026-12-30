import { createHash } from "node:crypto";
import { oneLine } from "@intentic/base/one-line";
import { LEFT_OPEN_NO_ANSWER, leftOpenInMessage, type LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";

/* THE PART OF A CLOSING THAT SAYS SOMETHING WAS LEFT UNDONE OR ASKS THE READER SOMETHING, read without a model. It gates
   the `left-open` job (a turn whose closing names nothing open and asks nothing, with nothing open before it, asks no
   model at all) and is the whole account where no model is set for that job.

   Built against every closing in this workspace's history (2026-12-17 audit, conversation plate-8zb4: 7,400 turns): an
   agent says it in one of two shapes. A section under its own heading or bold lead ("## Not done", "**Still open:**",
   "Left for you:"), or a sentence inside some other paragraph ("Not done: input to the program…", "…needs a separate
   fix", "is a bigger piece of work"). Both are read; which of them is a skipped check rather than work is the job's to
   sort, not this file's.

   Questions are read by themselves (questionsIn): of the 53 closings of 2026-12-22 to 24 that asked something, 27 got no
   note at all, since "Should I drop the old column?" says nothing about being open. */

// Words a heading or a bold lead opens with when what follows is open work. Matched at the start of the lead, so
// "Remaining risk is low" in running prose does not open a section.
const LEAD =
    /^(?:still open|left open|left undone|left for (?:you|later|a follow[- ]?up)|not (?:yet )?(?:done|finished|fixed|implemented|addressed|built|wired|covered|included)|what(?:'s| is) (?:left|not done|still open|open)|what i (?:didn't|did not) (?:do|get to)|remaining(?: work| items| gaps)?|open (?:items?|questions?|points?|work)|follow[- ]?ups?|next steps?|deferred|known gaps?|gaps|unfinished|to ?do|still to do|needs you|waiting (?:on|for) you|for you to (?:do|decide)|(?:what )?i need from you|needed from you|(?:(?:my |one |two |three |\d+ )?questions?(?: for you)?|(?:your|one|two|\d+) (?:call|decisions?)|decisions?(?: for you| needed)?)$)\b/iu;

// A heading, a bold lead on its own (`**Not done**`, `**Not done:**`), a bold lead opening a paragraph
// (`**Not done:** the shell…`), or a short plain label ending in a colon. Captures the lead's words.
const HEADING = /^\s*(?:#{1,6}\s+(.+?)\s*:?\s*$|\*\*([^*]{2,80}?):?\*\*:?(?:\s|$)|__([^_]{2,80}?):?__:?(?:\s|$)|([A-Z][\w' -]{2,40}):\s*$)/u;

// A sentence that says it, wherever it stands.
const SENTENCE =
    /\b(?:still open|left open|not done\b|not yet (?:done|wired|implemented|built|fixed|handled|covered)|didn't get to|did not get to|left (?:it |that |this |them )?for (?:a |another |the next )?(?:follow[- ]?up|later|separate|next)|needs? (?:a |its own )?separate (?:fix|change|pass|piece)|(?:a )?bigger piece of work|still (?:needs?|to be done|missing|unimplemented|not wired|broken|failing)|remains? (?:to be done|open|unfixed|unimplemented))/iu;

// A closing that says there is nothing: "Nothing is left open", "nothing remains", "No open items".
const NOTHING = /^\W*(?:nothing(?: is| was)?(?: left| still)?(?: open| to do| remains| outstanding| pending)|no (?:open|remaining|outstanding) (?:items|work|points|questions))\b/iu;
// Words that take some of it back: "Nothing is left to do except the release".
const EXCEPT = /\b(?:but|except|apart from|other than|besides|until|unless|though|however)\b/iu;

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

// What is quoted, shown or linked rather than said to the reader: code, a quoted block, a table's row, a string in quotes.
const SHOWN = /```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]*`|^\s*(?:>|\|).*$|"[^"\n]{0,200}"|“[^”\n]{0,200}”|«[^»\n]{0,200}»|https?:\/\/\S+/gmu;
const SENTENCES = /(?<=[.!?])(?:\s+|$)/u;
// A question put to the reader wherever it stands; any other is one only where its paragraph or list item ends on it,
// since a writer's own ("Why did it fail? The cache…") is answered in the next breath.
const TO_READER = /\b(?:you|your|i|me|we|us)\b|^(?:should|shall|can|may|ok|okay|which)\b/iu;

/** The questions a closing asks its reader, in its own words and order. */
export const questionsIn = (closing: string): string[] => {
    const asked: string[] = [];
    // A dropped code span leaves a word in its place, so the sentence around it still reads as one.
    for (const paragraph of closing.replaceAll(SHOWN, (shown) => (shown.startsWith("`") && !shown.startsWith("```") ? shown.replaceAll("?", "") : " ")).split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)])\s)/u)) {
        const heading = /^\s*#{1,6}\s/u.test(paragraph);
        const sentences = plain(paragraph.replace(/^\s*#{1,6}\s+/u, "")).split(SENTENCES).filter((sentence) => sentence !== "");
        for (const [index, sentence] of sentences.entries()) {
            const ends = index === sentences.length - 1 && !heading;
            if (/\w.*\?\W*$/u.test(sentence) && (ends || TO_READER.test(sentence)) && !onlyShips(sentence)) {
                asked.push(sentence);
            }
        }
    }
    return asked;
};

/** Whether the closing says outright that nothing is left, which clears what an earlier one left. */
export const saysNothingLeft = (closing: string): boolean =>
    closing
        .replaceAll(SHOWN, " ")
        .split(/\n+/u)
        .flatMap((line) => plain(line).split(SENTENCES))
        .some((sentence) => NOTHING.test(sentence) && !EXCEPT.test(sentence));

/** The closing's own words about what it left undone and what it asks, joined in order; undefined when it names none. */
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
    const said = plain(found.join(" "));
    found.push(...questionsIn(closing).filter((question) => !said.includes(question)));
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
// The same put as a question ("Should I land it?", "OK to push this?"), of the work itself: "merge the two pages" is work.
const SHIPS_ASKED = new RegExp(
    String.raw`^(?:(?:should|shall|can|may|could) (?:i|we)|(?:do you |would you )?(?:want|like) me to|ok(?:ay)?(?: for me)? to)(?: now)? ${STEP}(?: (?:and|or) ${STEP})*(?: (?:it|this|these|them|all of it|(?:the|this|my) (?:work|changes?|branch|fix(?:es)?)))?(?: now| already)?\s*\?$`,
    `iu`,
);
// A release reminder worded as an offer after the change was made (seal-c5q2). A separate build task or an
// instruction to deploy in a particular order is still work.
const BUILD_AND_SHIP = /^build and (?:re)?deploy (?:the |our )?[\w -]+ (?:site|app|image|build|bundle) so [^.!?]+[.!]?$/iu;
const SHIPS = [
    BUILD_AND_SHIP,
    new RegExp(String.raw`^${STEP}(?:$|\s*,|\s+(?:and|or|the|it|this|these|those|your|all|changes?|[\w-]+['’]s)\b)`, `iu`),
    /^(?:rebuild|restart|update)(?:ing)? (?:(?:and|or) \w+ )?(?:the |your )?(?:sandbox|daemon|editor|app|image)(?:$| (?:so|to|for)\b)/iu,
    /^(?:nothing|none of (?:it|this)|it|this|all of (?:it|this))\b.{0,20}\b(?:committed|landed|landing|deployed|pushed|merged|released)\b/iu,
] as const;
// The press that lands it, on a card that stands in the chat with it: "Press Accept on this conversation's card so the finished work
// can land" stayed asked after the press, and was answered Done as well (a-tracked-check-my8ebpn3d). What it is for may follow.
const PRESSES_LAND =
    /^(?:please |to )?(?:press|click|tap|hit|use) (?:the )?(?:accept|land(?: now)?)(?: button)?(?: (?:on|in|for|under) [^,;:.!?]*\b(?:cards?|line|chat|conversation|board|branch|work)\b[^,;:.!?]*)?[.!]?$|^accept (?:the|this|its) [^.;!?]*\b(?:changes?|work|fix(?:es)?|branch)\b[^.;!?]*\bcards?\b[^.;!?]*[.!]?$/iu;
const SO_IT_LANDS = /,? (?:so (?:that )?[^.;!?]*\b(?:land|lands|go in|goes in|merge|merges|reach(?:es)? main)\b|to (?:land|accept|merge)\b)[^.;!?]*(?=[.!]?$)/iu;
const CONDITION = /\b(?:before|unless|if|whether|by hand|manually|conflicts?|breaking|into one)\b|[.!?]\s+\S/iu;
const pressesLand = (text: string): boolean => {
    const press = text.replaceAll(/["“”*]| \([^)]*\)/gu, ``).trim().replace(SO_IT_LANDS, ``);
    return PRESSES_LAND.test(press) && !CONDITION.test(press);
};

/** Whether an item says only that finished work is yet to be landed, committed or deployed. */
export const onlyShips = (text: string): boolean => SHIPS_ASKED.test(text.trim()) || pressesLand(text) || (!CONDITION.test(text) && SHIPS.some((form) => form.test(text.trim())));

// A question yes or no answers, by its words: one that opens on its verb ("Should I…", "Can I…"; Polish asks with "czy"),
// or an English order put as a question ("Remove the other three too?"). One that names alternatives, or asks what, which
// or when, wants more than that. Another language's is left as the model filed it.
const YES_NO = /^(?:(?:should|shall|can|could|may|might|must|will|would|do|does|did|is|are|was|were|has|have|had)(?:n['’]t)?|want|ok(?:ay)?|czy)\b/iu;
const ALTERNATIVES = /\bor\b(?! not\b)|\b(?:lub|albo)\b|(?!^)\bczy\b/iu;
const WH = /\b(?:what|which|who|whom|whose|when|where|why|how|whether)\b/iu;
// "Can you say which account…" opens on its verb and asks which.
const TELL = /^(?:can|could|will|would) you\b/iu;
const ENGLISH = /\b(?:the|and|of|for|with|this|that|it|too|instead|after|before)\b/iu;

/** Whether yes or no answers a question. */
export const asksYesNo = (text: string): boolean => {
    const question = text.trim();
    if (ALTERNATIVES.test(question)) {
        return false;
    }
    return YES_NO.test(question) ? !(TELL.test(question) && WH.test(question)) : /\?\W*$/u.test(question) && ENGLISH.test(question) && !WH.test(question);
};

// What opens something and must not be read in a chat, in English and the four other languages the app speaks. A code only
// where it is said to be one that is sent or typed, since "code" alone is what is written about here all day.
const CREDENTIAL = [
    `pass(?:word|phrase|code)s?|(?:api|access|secret|private|licen[cs]e|signing|recovery) keys?|secrets?|tokens?|credentials?|pin`,
    `(?:one-time|2fa|verification|sign-in|login|confirmation|security|sms) codes?`,
    `hasł[oa]\\w*|passwort|kennwort|mot de passe|contraseñas?`,
].join(`|`);
const NAMES_CREDENTIAL = new RegExp(`(?<![\\p{L}\\d])(?:${CREDENTIAL})(?![\\p{L}\\d])`, `iu`);
// It is asked to be handed over where the item opens on that, and names it within a few words: "Provide the sudo password",
// "What is the API key for staging?". Elsewhere it is only spoken of: "Save offline copies of the signing key", "Type the
// PIN on the PC".
const HANDS_OVER = new RegExp(
    `^\\W*(?:(?:please|you|to|can you|could you|i|we) )*(?:provide|give|share|send|supply|paste|tell|what(?:'s| is| are)|need|podaj|wklej|jakie jest|gib|nenne|fournir|donne[rz]?|proporciona|dame) (?:\\S+ ){0,4}(?:${CREDENTIAL})(?![\\p{L}\\d])`,
    `iu`,
);
// What work the agent offers says it would need: "Clear the CI leftovers, which needs your sudo password".
const NEEDS_IT = /\b(?:needs?|requires?|with|once i have|given|wymaga|braucht|nécessite|necesita)\b/iu;

/** Whether an item takes a password, a key, a token or a code: one it asks for, or for work (`offered`) one it says that needs. */
export const asksForSecret = (text: string, offered = false): boolean => HANDS_OVER.test(text) || (offered && NEEDS_IT.test(text) && NAMES_CREDENTIAL.test(text));

// A conversation as people name it: "fawn-8r92". Any hyphened word ending in four characters reads as one, so whoever asks
// looks each up.
const HANDLE = /\b[a-z]+(?:-[a-z]+)*-[a-z0-9]{4,}\b/gu;

/** What in a text reads as a conversation's name, each once. */
export const handlesIn = (text: string): readonly string[] => [...new Set(text.match(HANDLE) ?? [])];

// An item that is only the answering of a card. "Approve" alone may be of anything, so the card itself has to be named.
const ANSWERS_CARD = /\b(?:answer|approve|allow|accept|confirm|decline|respond to|say yes)\b.*\bcards?\b/iu;

/** Which of the cards waiting an item only asks to have answered: the one it shares a conversation's name with, or the only one there is. */
export const namesCard = (text: string, cards: readonly string[]): number | undefined => {
    if (cards.length === 0 || !ANSWERS_CARD.test(text)) {
        return undefined;
    }
    const at = cards.findIndex((card) => handlesIn(card).some((handle) => text.includes(handle)));
    return at !== -1 ? at : cards.length === 1 ? 0 : undefined;
};

// What a person is asked for that the sandbox sees happen by itself, and the words of an item that asks for that alone:
// one that goes on ("Land it, then restart the app") still has the rest of it to do.
const HAPPENS = { land: String.raw`(?:land|merge|commit|accept)`, push: String.raw`(?:push|back up)` } as const;
export type Happened = keyof typeof HAPPENS;
const ASKS_FOR = String.raw`(?:(?:please|you|to|should (?:i|we|you)|(?:decide|say|choose|confirm) (?:whether|if|when)(?: to)?|(?:give )?(?:approval|permission|a yes) (?:to|for)|approve|confirm|ok(?:ay)? to|the|a) )*`;
const GOES_ON = /[,;:]|[.!?]\s+\S|\b(?:then|before|after|once|and (?!(?:commit|land|merge|push|back up)\b))/iu;

/** Whether an item asks only for a step that has now happened. */
export const metBy = (text: string, happened: Happened): boolean =>
    new RegExp(String.raw`^${ASKS_FOR}${HAPPENS[happened]}(?:t?ing)?(?=\W*$| (?:it|this|that|these|the|your|my|all|its|on|to|into|and|of)\b| [\w-]+['’]s\b)`, `iu`).test(text.trim()) &&
    !GOES_ON.test(text.trim());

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

// Words that make a line a question, an order or a sentence, and say nothing of what it is about.
const FILLER = new Set(
    `a all also an and any are as at be by can could do does for from go how i if in into is it its like may me my now of on or our please shall should so still that the them then these this those to too up want we what when whether which will with would you your`.split(` `),
);
const wordsOf = (text: string): string[] => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !FILLER.has(word));

// The same word up to its ending: "drop" and "dropped", "checkout" and "checkouts". Shorter words must match whole.
const STEM = 4;
const ENDING = 3;
const sameWord = (one: string, other: string): boolean => {
    const [short, long] = one.length <= other.length ? [one, other] : [other, one];
    return short === long || (short.length >= STEM && long.length - short.length <= ENDING && long.startsWith(short));
};

// A retelling can add why the reader must do it ("Remove the old key, since only a person can delete it").
const actionWords = (text: string): string[] =>
    wordsOf(text.replace(/, (?:since|because) only (?:you|a person) can .+$/iu, "").replaceAll(/\bremove\b/giu, "delete"));

/** Whether a line put to a person already says everything another one does: "Can I restart rog now?" names "Restart rog". */
export const namedBy = (asked: string, text: string): boolean => {
    const known = actionWords(asked);
    const includes = (words: string[]): boolean => words.length > 0 && words.every((word) => known.some((one) => sameWord(one, word)));
    if (includes(actionWords(text))) {
        return true;
    }
    // A single "Shall I fix A and B?" can come with two descriptions of the unfixed bugs (kale-3zjv). Require
    // the whole name of the bug, not just a shared word like "error", before dropping the extra offer.
    const bug = /^(?:the )?unfixed (.+?)(?: (?:shown |seen )?(?:when|while|after|that) .+)?$/iu.exec(text)?.[1];
    const subject = bug === undefined ? [] : wordsOf(bug);
    return known.includes("fix") && subject.length >= 2 && includes(subject);
};

// The same word in another of its forms, where a language changes the ending rather than adds one: "wersję" and "wersji".
const sameRoot = (one: string, other: string): boolean => {
    let shared = 0;
    while (shared < one.length && one[shared] === other[shared]) {
        shared += 1;
    }
    return one === other || (shared >= STEM && Math.max(one.length, other.length) - shared <= ENDING);
};

/** Whether two lines are about one thing: half the words of the shorter are in the other. Loose, for what must not be missed. */
export const sameMatter = (one: string, other: string, same = sameWord): boolean => {
    const [short, long] = [wordsOf(one), wordsOf(other)].toSorted((a, b) => a.length - b.length) as [string[], string[]];
    return short.length > 0 && short.filter((word) => long.some((known) => same(known, word))).length * 2 >= short.length;
};

// What says of a thing that it did not happen or still waits: a refusal, a failure, a remainder, a word to the reader, in the
// five languages the app speaks. Wide on purpose, since it only lets stand what the sort has listed itself: ten English words
// stood here for a day (2026-12-29), and "the pin isn't moved", "I skipped the second" and every reply in another language
// left a task the reader had asked for off the card, with nothing said of it.
const UNDONE_WORDS = [
    String.raw`\p{L}+n['’]t|not|cannot|never|neither|none|fail(?:s|ed|ing|ure)?|unable|blocked|stuck|refused|rejected|skipp(?:ed|ing)|left|still|yet|remains?|remaining|pending|later|unfinished|incomplete|wait(?:s|ing)?|needs?|until|unless|please|try(?:ing)? again|(?:tell|ask) me|let me know|(?:your|up to) (?:you|call|turn|decision)`,
    String.raw`nie|jeszcze|nadal|wciąż|dopiero|czeka\p{L}*|został[oay]?|brakuje|wymaga\p{L}*|potrzeb\p{L}+|proszę|daj znać|powiedz`,
    String.raw`nicht|kein\p{L}*|noch|offen|fehl\p{L}+|gescheitert|leider|bitte|brauch\p{L}+|bleib\p{L}+|warte\p{L}*|sag\p{L}*`,
    String.raw`nunca|aún|todavía|falta\p{L}*|fall[óa]\p{L}*|pendientes?|queda\p{L}*|espera\p{L}*|necesit\p{L}+|por favor|dime|avísame|no(?! longer)`,
    String.raw`n['’]\p{L}+|ne|pas|jamais|encore|reste\p{L}*|manque\p{L}*|échou\p{L}+|échec|attend\p{L}*|besoin|faut|veuillez|dites?-moi`,
].join("|");
const UNDONE = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${UNDONE_WORDS})(?![\p{L}\p{N}])`, "iu");
// One of several by its place, which names none of them: "The second failed: the API refused the key".
const BY_PLACE = /\b(?:first|second|third|fourth|fifth|last|other|others|rest|(?:one|two|three|some|half|none) of)\b/iu;
// A sentence that goes on about the thing the one before it named: "The pin: I looked at it. It isn't moved."
const GOES_ON_ABOUT = /^(?:it|this|that|they|these|those|both|neither|which)\b/iu;

// What a closing says, sentence by sentence: one that only goes on about the last stays with it, and a list item is read
// with the words that open its list ("I couldn't finish two:").
const accountsIn = (closing: string): string[] => {
    const told: string[] = [];
    let opener = "";
    for (const line of closing.split("\n").filter((one) => one.trim() !== "")) {
        const listed = LIST_ITEM.test(line);
        const sentences = plain(line.replace(/^\s*#{1,6}\s+/u, "")).split(SENTENCES).filter((sentence) => sentence !== "");
        for (const [index, sentence] of sentences.entries()) {
            if (index > 0 && GOES_ON_ABOUT.test(sentence)) {
                told.push(`${told.pop() ?? ""} ${sentence}`);
            } else {
                told.push(listed ? `${opener} ${sentence}`.trim() : sentence);
            }
        }
        if (!listed) {
            opener = /:\W*$/u.test(line) ? (sentences.at(-1) ?? "") : "";
        }
    }
    return told;
};

// The words an item itself uses are taken out first: "refused" in "Switches hold a refused click silently" says nothing of
// whether that was fixed. A plain no stays, since told again of the same thing it says that nothing changed.
const NEGATES = /^(?:\p{L}+n['’]t|not|cannot|never|still|yet|nie|jeszcze|nadal|wciąż|nicht|kein\p{L}*|noch|nunca|no|aún|todavía|ne|pas|encore)$/iu;
const saysUndone = (account: string, text: string): boolean => {
    const own = new Set(text.toLowerCase().match(/[\p{L}\p{N}'’]+/gu));
    return UNDONE.test(account.replaceAll(/[\p{L}\p{N}'’]+/gu, (word) => (own.has(word.toLowerCase()) && !NEGATES.test(word) ? "" : word)));
};

/**
 * Whether a closing leaves an item its reader has already answered to be done after all: it says so of it, or gives the
 * errand out again by its own verb ("Reload the editor to see it", never "you reloaded the editor"). `task` is one handed to
 * the agent, which a reply on several may name by its place alone.
 */
export const leavesUndone = (closing: string, text: string, { task, errand }: { readonly task: boolean; readonly errand: boolean }): boolean => {
    const [verb] = actionWords(text);
    return accountsIn(closing).some((account) => {
        const about = sameMatter(account, text, sameRoot);
        return (about && errand && verb !== undefined && actionWords(account).includes(verb)) || ((about || (task && BY_PLACE.test(account))) && saysUndone(account, text));
    });
};

// An item the card's own message quotes with no answer under it (web leftAnswers.ts `asked`).
const UNANSWERED = new RegExp(String.raw`^(.+)\n→ (?:${LEFT_OPEN_NO_ANSWER.map((words) => words.replaceAll(".", String.raw`\.`)).join("|")})$`, "gmu");

/** The rows the message took up, those explicitly passed over and the words to show the sorter. */
export const readBack = (said: string, items: readonly LeftOpenItem[]) => {
    const words = said.replaceAll(UNANSWERED, "").trim();
    return {
        sent: leftOpenInMessage(said, items),
        unanswered: [...said.matchAll(UNANSWERED)].map((match) => match[1] ?? ""),
        words: words === "" ? undefined : words,
    };
};

/** An item's id: the same words name the same item, so a later turn re-listing it keeps what was set aside apart. */
export const leftOpenId = (text: string): string =>
    createHash(`sha256`).update(text.toLowerCase().replaceAll(/\W+/gu, ` `).trim()).digest(`hex`).slice(0, 10);
