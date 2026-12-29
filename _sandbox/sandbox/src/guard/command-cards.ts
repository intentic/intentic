import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import { type CommandMatch, type CommandSpan, mergeSpans } from "@intentic/sandbox-contract/policy/command-classes";
import type { CommandClass } from "@intentic/sandbox-contract/schemas/command-admission";
import type { AskWords } from "./ask-words.js";
import type { GuardSubject } from "./command-guard.js";

// WHAT THE COMMAND GATE'S CARD (guard/command-guard.ts) SHOWS OF A COMMAND, and what the agent is told of it.

// The yes is kept for the folder too, so a conversation woken after its context was compacted is told which. A `cd` put in
// front of the command would make it another one, asked about afresh. A script has no folder to choose.
const sameCall = ({ noun, language }: GuardSubject, folder: string | undefined): string =>
    folder === undefined || language !== "bash"
        ? `Run it now with exactly the same ${noun}: the same tool and exactly the same text.`
        : `Run it now with exactly the same ${noun}: the same tool, exactly the same text and the same folder, ${folder}. ` +
          `If you are not in that folder, go there in a call of its own first, not in front of the ${noun}.`;

/** What the gate says of one command, run in `folder`, however its card comes out. Pure. */
export const commandWords = (program: string, subject: GuardSubject, folder: string | undefined): AskWords => ({
    doing: `running this ${subject.noun}`,
    call: program,
    notYet: "It has not run yet",
    again: sameCall(subject, folder),
    declinedSo: "it did not run",
    another: "look for another way to do the same thing",
});

// How much of the command the card shows: long enough to identify a heredoc, short enough to stay a card.
const SHOWN = 400;

// How the excerpt splits when the flagged fragment sits past a head-only cut: `HEAD` chars identify the program, `LEAD`
// chars of run-up keep the fragment in context.
const HEAD = 120;
const LEAD = 40;

// Clips spans to one segment and rebases them onto it, so a span straddling the edge stops there too.
const spansWithin = (spans: readonly CommandSpan[], from: number, to: number, shift: number): CommandSpan[] =>
    spans
        .filter((span) => span.start < to && span.end > from)
        .map((span) => ({ start: Math.max(span.start, from) + shift, end: Math.min(span.end, to) + shift }));

// States the elided character count instead of trailing off; bracketed so it reads as an insertion.
const elision = (count: number): string => `\n[… ${count} character${count === 1 ? `` : `s`} not shown …]\n`;

// Excerpt for the card: enough of the program to judge, with the matched spans intact. Splits into head + fragment
// window (eliding the middle) when a flagged fragment would otherwise fall outside a head-only cut.
export const programAsk = (program: string, subject: GuardSubject, matches: readonly CommandMatch[], held: CommandClass | undefined): ProgramAsk => {
    const spans: readonly CommandSpan[] = mergeSpans(
        matches.filter((match) => held === undefined || match.commandClass === held).flatMap((match) => match.spans),
    );
    const language = subject.language;
    if (program.length <= SHOWN) {
        return { text: program, language, truncated: false, spans: [...spans] };
    }
    // Mark already fits inside a plain head cut; taking one avoids an elision that would skip nothing.
    const first = spans[0];
    if (first === undefined || first.end <= SHOWN) {
        return { text: program.slice(0, SHOWN), language, truncated: true, spans: spansWithin(spans, 0, SHOWN, 0) };
    }
    const from = first.start - LEAD;
    // Mark starts inside (or near) the head and only its tail runs long: a head cut already reaches it.
    if (from <= HEAD) {
        return { text: program.slice(0, SHOWN), language, truncated: true, spans: spansWithin(spans, 0, SHOWN, 0) };
    }
    const head = program.slice(0, HEAD);
    const gap = elision(from - HEAD);
    const window = program.slice(from, from + (SHOWN - HEAD));
    return {
        text: `${head}${gap}${window}`,
        language,
        truncated: true,
        spans: [...spansWithin(spans, 0, HEAD, 0), ...spansWithin(spans, from, from + window.length, head.length + gap.length - from)],
    };
};
