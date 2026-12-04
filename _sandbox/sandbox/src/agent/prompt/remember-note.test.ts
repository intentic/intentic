import { opensWithInjectedNote } from "@intentic/constants";
import { preambleNotes } from "../../sessions/vocabulary/prompt-envelope.js";
import { REMEMBER_NOTE, rememberNoteFor, statesLastingRule } from "./remember-note.js";
import { withTurnPreamble } from "./turn-preamble.js";

const PERSON = { spawned: false, unattended: false };

test("a message that states a lasting rule about how work is done gets the note, in English and Polish", () => {
    for (const message of [
        "From now on, answer in Polish.",
        "Going forward we use bun, not npm.",
        "Always run the tests before you report done.",
        "please always use pnpm here",
        "Never commit straight to main.",
        "Fix the import. Also, never add a dependency without asking.",
        "Don't ever push without asking me first",
        "Remember to keep the changelog updated.",
        "Remember: screenshots go in /tmp.",
        "Rules for this repo:\n- always prefer rg\n- keep functions small",
        "You should never touch the generated files.",
        "We always squash before merging.",
        "Every time you finish a feature, update the README.",
        "Od teraz pisz commity po angielsku.",
        "Zapamiętaj: testy uruchamiamy przez pnpm.",
        "Za każdym razem sprawdzaj typy przed commitem.",
        "Zawsze używaj pnpm.",
        "Nigdy nie commituj do main.",
        "Pamiętaj, że deploy idzie przez CI.",
        "Na przyszłość: pliki tymczasowe do /tmp.",
    ]) {
        expect([message, statesLastingRule(message)]).toEqual([message, true]);
        expect(rememberNoteFor(message, PERSON)).toBe(REMEMBER_NOTE);
    }
});

test("an ordinary task, a question, or a report that merely says never or always gets nothing", () => {
    for (const message of [
        "Fix the failing test in src/app.ts",
        "I never saw this error before, can you look?",
        "Why does the build always fail on CI?",
        "The button never loads after login.",
        "It's broken, never works on Safari.",
        "Never mind, I found it.",
        "Do you remember where the config lives?",
        "Remember when we moved the API? Find that commit.",
        "Deploy the always-on worker.",
        "Nigdy nie działało na Safari.",
        "Czy pamiętasz, gdzie jest konfiguracja?",
        "Dodaj przycisk do widoku ustawień.",
    ]) {
        expect([message, statesLastingRule(message)]).toEqual([message, false]);
        expect(rememberNoteFor(message, PERSON)).toBeUndefined();
    }
});

test("a spawned child's brief and an unattended turn's prompt never get it, whatever they say", () => {
    expect(rememberNoteFor("From now on, always use pnpm.", { spawned: true, unattended: false })).toBeUndefined();
    expect(rememberNoteFor("From now on, always use pnpm.", { spawned: false, unattended: true })).toBeUndefined();
});

test("the note says what to run and what it is not for, and comes back off a stored prompt under its own title", () => {
    expect(REMEMBER_NOTE.text).toContain('`instructions propose --text "…" --why "…"`');
    expect(REMEMBER_NOTE.text).toContain("`--file <repo>`");
    expect(REMEMBER_NOTE.text).toContain("do not write the rule into an AGENTS.md yourself");
    expect(opensWithInjectedNote(REMEMBER_NOTE.text)).toBe(true);
    expect(preambleNotes(withTurnPreamble([REMEMBER_NOTE.text], "From now on, use pnpm."))).toEqual([REMEMBER_NOTE]);
});
