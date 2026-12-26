// Every keystroke over a live browser picture goes to exactly one place: the page, the pane's own chrome, or the host
// (`device`, which must neither send nor prevent it). What stays with the host matters as much as what is forwarded.
import { type KeyIntent, keyIntent } from "./keyIntent";

type Modifier = `ctrl` | `meta` | `shift` | `alt` | `altGraph` | `composing` | `ime`;
type Row = readonly [key: string, held: readonly Modifier[], intent: KeyIntent, code?: string];

// SAFETY: a keydown as the host reports it, with only the fields the decision reads. `altGraph` is the modifier an engine
// may report whatever ctrl and alt say; `ime` is Safari's keyCode for a keydown an input method already took.
const press = ([key, held, , code]: Row): KeyboardEvent =>
    ({
        key,
        code: code ?? ``,
        ctrlKey: held.includes(`ctrl`),
        metaKey: held.includes(`meta`),
        shiftKey: held.includes(`shift`),
        altKey: held.includes(`alt`),
        isComposing: held.includes(`composing`),
        keyCode: held.includes(`ime`) ? 229 : 0,
        getModifierState: (name: string) => name === `AltGraph` && held.includes(`altGraph`),
    }) as unknown as KeyboardEvent;

const HOST: KeyIntent = { kind: `device` };
const text = (typed: string): KeyIntent => ({ kind: `text`, text: typed });
const command = (name: Extract<KeyIntent, { kind: `command` }>[`command`]): KeyIntent => ({ kind: `command`, command: name });
const page = (key: string, flags: { ctrl?: true; shift?: true } = {}): KeyIntent => ({ kind: `key`, frame: { type: `key`, key, ...flags } });
const copies = (key: string): KeyIntent => ({ kind: `clipboard`, frame: { type: `key`, key, ctrl: true } });

const named = (rows: readonly Row[]) => rows.map((row): [string, Row] => [`${[...row[1], row[0]].join(`+`)}${row[3] === undefined ? `` : ` (${row[3]})`}`, row]);

describe("from a PC", () => {
    test.each(
        named([
            [`k`, [], text(`k`)],
            [`K`, [`shift`], text(`K`)],
            [`😀`, [], text(`😀`)],
            // A button or a checkbox answers a space keystroke; an inserted character reaches only a text field.
            [` `, [], page(` `)],
            [`Enter`, [], page(`Enter`)],
            // Shift dropped, a selection collapses into a caret move.
            [`ArrowLeft`, [`shift`], page(`ArrowLeft`, { shift: true })],
            [`ArrowLeft`, [`ctrl`, `shift`], page(`ArrowLeft`, { ctrl: true, shift: true })],
            [`Backspace`, [`ctrl`], page(`Backspace`, { ctrl: true })],
            [`a`, [`ctrl`], page(`a`, { ctrl: true })],
            [`Z`, [`ctrl`, `shift`], page(`z`, { ctrl: true, shift: true })],
            [`u`, [`ctrl`], page(`u`, { ctrl: true })],
            // The selection is read back into the person's own clipboard first; a paste is the host's, whose clipboard is the real one.
            [`c`, [`ctrl`], copies(`c`)],
            [`x`, [`ctrl`], copies(`x`)],
            [`v`, [`ctrl`], HOST],
            // The tabs and the address bar are the pane's: forwarded, Ctrl+L would focus an omnibox the picture does not show.
            [`t`, [`ctrl`], command(`newTab`)],
            [`l`, [`ctrl`], command(`address`)],
            [`F5`, [], command(`reload`)],
            [`ArrowLeft`, [`alt`], command(`back`)],
            [`Tab`, [`ctrl`, `shift`], command(`prevTab`)],
            [`PageDown`, [`ctrl`], command(`nextTab`)],
            [`T`, [`ctrl`, `shift`], command(`reopenTab`)],
            [`+`, [`ctrl`, `shift`], command(`zoomIn`), `Equal`],
            [`+`, [`ctrl`], command(`zoomIn`), `NumpadAdd`],
            [`p`, [`ctrl`], command(`print`)],
            // Ctrl+I italicizes on the page; Ctrl+Shift+I opens the developer tools.
            [`i`, [`ctrl`], page(`i`, { ctrl: true })],
            [`I`, [`ctrl`, `shift`], command(`devtools`)],
            // On a Cyrillic layout a chord reports the letter it types there; Chromium reads the physical key.
            [`е`, [`ctrl`], command(`newTab`), `KeyT`],
            [`ф`, [`ctrl`], page(`a`, { ctrl: true }), `KeyA`],
            [`F1`, [], HOST],
            [`n`, [`ctrl`], HOST],
            [`N`, [`ctrl`, `shift`], HOST],
            [`f`, [`alt`], HOST],
        ]),
    )("%s", (_name, row) => expect(keyIntent(press(row), false)).toEqual(row[2]));
});

// AltGr is how most of Europe types: ą and ł on a Polish layout, @ and € on a German one. Windows reports it as Ctrl and
// Alt held together, Linux as AltGraph alone; read as a chord, it went to the host and typed nothing.
describe("AltGr", () => {
    test.each(
        named([
            [`ą`, [`ctrl`, `alt`, `altGraph`], text(`ą`), `KeyA`],
            [`Ą`, [`ctrl`, `alt`, `shift`, `altGraph`], text(`Ą`), `KeyA`],
            [`ł`, [`altGraph`], text(`ł`), `KeyL`],
            // An engine without the modifier: the key types something other than its own letter.
            [`€`, [`ctrl`, `alt`], text(`€`), `KeyE`],
            [`{`, [`ctrl`, `alt`], text(`{`), `Digit7`],
            // A real Ctrl+Alt chord types its own key, and is still the host's.
            [`a`, [`ctrl`, `alt`], HOST, `KeyA`],
            [`a`, [`ctrl`, `alt`, `altGraph`], HOST, `KeyA`],
            [`Delete`, [`ctrl`, `alt`], HOST, `Delete`],
        ]),
    )("%s", (_name, row) => expect(keyIntent(press(row), false)).toEqual(row[2]));
});

// What an input method commits arrives as text on the input sink, so its keydowns are left alone or it never sees them;
// the Enter that confirms a candidate, sent on, would submit the remote form.
test.each(
    named([
        [`Process`, [], HOST],
        [`Unidentified`, [], HOST],
        [`Dead`, [], HOST],
        [`Enter`, [`composing`], HOST],
        [`Enter`, [`ime`], HOST],
    ]),
)("an input method keeps %s", (_name, row) => expect(keyIntent(press(row), false)).toEqual(row[2]));

// A Mac's text keys, which the Linux page spells with Ctrl and Home/End: ⌥← in a form once went Back.
describe("from a Mac", () => {
    test.each(
        named([
            [`a`, [`meta`], page(`a`, { ctrl: true })],
            [`v`, [`meta`], HOST],
            [`l`, [`meta`], command(`address`), `KeyL`],
            [`[`, [`meta`], command(`back`)],
            [`ArrowLeft`, [`meta`], page(`Home`)],
            [`ArrowDown`, [`meta`, `shift`], page(`End`, { ctrl: true, shift: true })],
            [`ArrowLeft`, [`alt`], page(`ArrowLeft`, { ctrl: true })],
            [`Backspace`, [`alt`], page(`Backspace`, { ctrl: true })],
            [`Backspace`, [`meta`], { ...page(`Home`, { shift: true }), after: { type: `key`, key: `Backspace` } } as KeyIntent],
            [`a`, [`ctrl`], page(`Home`), `KeyA`],
            [`c`, [`ctrl`], HOST, `KeyC`],
            [`ą`, [`alt`], text(`ą`), `KeyA`],
            [`Dead`, [`alt`], HOST, `KeyE`],
            // ⌘H hides the app, which is the person's.
            [`h`, [`meta`], HOST],
            // Option makes ⌥I a dead key, so the physical key says which tool.
            [`Dead`, [`meta`, `alt`], command(`devtools`), `KeyI`],
        ]),
    )("%s", (_name, row) => expect(keyIntent(press(row), true)).toEqual(row[2]));
});
