import { splitTurnPreamble } from "../../sessions/vocabulary/prompt-envelope.js";
import { composeWirePrompt } from "../../agent/prompt/turn-preamble.js";
import { answeredNote } from "./answered-note.js";

const BELL = { text: "Turn on notifications in the app", pick: "done", at: 20 } as const;
const CACHE = { text: "Should I also clear the caches?", pick: "no", at: 21 } as const;

test("tells the next turn what was answered with a press alone, in words that come off its message again", () => {
    const note = answeredNote({ answeredAt: 10, leftOpenAnswered: [{ text: "Plug the phone in", pick: "done" }, BELL, CACHE] }, "Now the other page.");
    expect(note?.text.split("\n").slice(-2)).toEqual([`- ${BELL.text} → I have done it`, `- ${CACHE.text} → no`]);
    expect(splitTurnPreamble(composeWirePrompt([note!], "Now the other page.")).words).toBe("Now the other page.");
});

test("tells it once, and leaves out what the message says itself", () => {
    expect(answeredNote({ answeredAt: 30, leftOpenAnswered: [BELL, CACHE] }, "Go on.")).toBeUndefined();
    expect(answeredNote({ leftOpenAnswered: [BELL] }, `${BELL.text}\n→ Done.\n\nWhich account?\n→ The work one.`)).toBeUndefined();
    expect(answeredNote(undefined, "Go on.")).toBeUndefined();
});
