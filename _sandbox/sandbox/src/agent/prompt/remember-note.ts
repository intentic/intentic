import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { REMEMBER_NOTE_HEADER, REMEMBER_NOTE_TITLE } from "../../sessions/vocabulary/prompt-envelope.js";

/* A RULE THE OWNER STATES, KEPT BY THEIR APPROVAL (2026-12-04; needs/kinds/instruction-need.ts, bin/instructions).

   Until then every turn's system prompt carried the paragraph (guidance.ts REMEMBER): when the owner states a lasting
   rule or preference about how work is done here, propose it for the workspace's AGENTS.md. Transcripts of 917
   conversations since 11-15 held `instructions propose` in one. So it rides the turn's own message instead, beside the
   words that read like such a rule, leaving the cached system block alone. Matched conservatively, on phrasing about how
   work is done ("from now on", "always use…", "zapamiętaj"), not on every "never": a false match costs one note's tokens
   once, while a miss loses the rule for every conversation after it, so the patterns lean to matching a rule's usual
   shapes in English and Polish. Never beside a spawned child's message, which is its parent's brief, nor an unattended
   turn's, which is an automation's or a loop's standing prompt rather than someone speaking now. */

// Text a note is matched in may be any script; JS's \b knows only ASCII letters, so a word's edge is a letter-free side.
const START = String.raw`(?<![\p{L}\p{N}_])`;
const END = String.raw`(?![\p{L}\p{N}_])`;
const word = (body: string): RegExp => new RegExp(`${START}(?:${body})${END}`, "iu");

// Where an imperative "always…"/"never…" stands: at the start of the message, a sentence, a line or a clause, or after
// words that make it one ("please", "you should", "make sure to", "we", "proszę", "musisz").
const LEAD = String.raw`(?:(?:^|[.!?;:,\n(])\s*(?:[-*•]\s+)?|${START}(?:please|you should|you must|you need to|you have to|make sure (?:to|you)|remember to|i want you to|i'd like you to|we|we should|let's|proszę|musisz|masz|powinieneś|powinnaś|należy|trzeba)\s+)`;

// What follows a bare "always"/"never" when it describes something rather than asks for something: "it never worked",
// "never seen this", "nigdy jej nie widziałem".
const DESCRIBES = String.raw`(?:mind|works?|worked|working|seems?|seemed|was|were|is|are|been|had|has|have|happens?|happened|gets?|got|did|does|fails?|failed|ends?|ended|returns?|returned|shows?|showed|knew|know|thought|saw|seen|heard|loads?|loaded|tej|jej|mój|twój|swój|tutaj|dzisiaj|wczoraj|działa|działało|był|była|było|jest)${END}`;

const IMPERATIVE_ALWAYS = new RegExp(String.raw`${LEAD}(?:always|never|don't ever|do not ever|zawsze|nigdy)\s+(?!(?:nie\s+)?${DESCRIBES})(?:nie\s+)?\p{L}`, "iu");

const RULE_PHRASES: readonly RegExp[] = [
    word("from now on|going forward|from here on(?: out)?|henceforth|for future (?:reference|conversations|tasks|sessions)|keep in mind"),
    word("every time you|each time you|whenever you"),
    // "Remember to…", "Please remember: …", never "do you remember", "I remember", "remember when we…".
    new RegExp(String.raw`(?:(?:^|[.!?;:\n(])\s*(?:[-*•]\s+)?|${START}(?:please|and|also|just)\s+)remember${END}(?!\s+(?:when|where|what|how|why|which|who|whom|whose|if|whether|me)${END})`, "iu"),
    word("od teraz|od dziś|od dzisiaj|od tej pory|od tej chwili|na przyszłość|zapamiętaj|zapamiętajcie|(?:za )?każdym razem"),
    // "Pamiętaj, że…", "pamiętaj żeby…", "Pamiętaj o…".
    new RegExp(String.raw`${START}pamiętaj(?:cie)?,?\s+(?:że|żeby|aby|o)${END}`, "iu"),
    IMPERATIVE_ALWAYS,
];

/** Whether a person's message reads like a lasting rule or preference about how work is done. Pure. */
export const statesLastingRule = (message: string): boolean => RULE_PHRASES.some((pattern) => pattern.test(message));

// The REMEMBER paragraph, a little shorter: what to run, what it does, and what it is not for.
const REMEMBER_TEXT =
    `${REMEMBER_NOTE_HEADER}\n\n` +
    "If the message below states a lasting rule or preference of the owner's about how work is done here (not an " +
    "instruction for this task alone), keep it for every later conversation: `instructions propose --text \"…\" --why \"…\"` " +
    "puts it on a card showing the exact change to the workspace's AGENTS.md (`--file <repo>` for one repository's own), " +
    "and their approval (under Comfort, the guardrails') writes it. Not for a convention you worked out yourself, which " +
    "belongs in the repository's own docs; and unless they asked you to edit that file, do not write the rule into an " +
    "AGENTS.md yourself.";

export const REMEMBER_NOTE: TurnNote = { title: REMEMBER_NOTE_TITLE, text: REMEMBER_TEXT };

/** The note a turn's message carries, or undefined: only a person's live message, only one that reads like a rule. Pure. */
export const rememberNoteFor = (message: string, turn: { readonly spawned: boolean; readonly unattended: boolean }): TurnNote | undefined =>
    turn.spawned || turn.unattended || !statesLastingRule(message) ? undefined : REMEMBER_NOTE;
