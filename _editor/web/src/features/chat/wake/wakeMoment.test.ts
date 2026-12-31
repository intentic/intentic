import type { PendingWake } from "./wakeDelivery";
import { agreed, type WakeMoment, wakeMoment, type WakeSnapshot, wordsOf } from "./wakeMoment";

// Which moment of the exchange the one surface draws, from what the listener and the delivery say at once.
const REST: WakeSnapshot = {
    phase: `listening`,
    mode: `wake`,
    modeUntil: undefined,
    modeSpan: undefined,
    readiness: { state: `ready` },
    held: false,
    addressed: undefined,
    missed: undefined,
    pending: undefined,
    sent: undefined,
    cancelled: undefined,
    talking: false,
    asks: undefined,
    waitsForSend: false,
    news: undefined,
};
const at = (differs: Partial<WakeSnapshot>): WakeMoment | undefined => wakeMoment({ ...REST, ...differs });
const NEW = { route: { kind: `new`, why: `asked` }, title: undefined } as const;
const card = (until?: number): PendingWake => ({ text: `Fix the build.`, name: `Teni`, next: undefined, to: NEW, instead: undefined, until, switched: false, unsure: false });

test(`listening with nothing said draws nothing, whoever else is talking`, () => {
    expect(at({})).toBeUndefined();
    expect(at({ readiness: { state: `loading` } })).toBeUndefined();
    expect(at({ phase: `off` })).toBeUndefined();
});

test(`a request goes from heard to written down to gone with its words on screen throughout`, () => {
    const said = `fix the build`;
    expect(at({ mode: `called`, modeUntil: 9 })).toMatchObject({ kind: `called`, lit: true, open: true, until: 9 });
    expect(at({ mode: `called`, modeUntil: 9, addressed: { words: said, settled: false, name: `Teni` } })).toMatchObject({ kind: `hearing`, guess: said, lit: true, until: undefined });
    expect(at({ addressed: { words: said, settled: true, name: `Teni` } })).toMatchObject({ kind: `writing`, guess: said, lit: true });
    expect(at({ pending: card(9) })).toMatchObject({ kind: `going`, written: `Fix the build.`, lit: false, until: 9 });
    expect(at({ sent: { text: `Fix the build.`, to: NEW, id: `a`, at: 0 } })).toMatchObject({ kind: `sent`, written: `Fix the build.` });
});

test(`a card that waits for the reader and one the reader holds are told apart, and neither runs out`, () => {
    expect(at({ pending: card(), waitsForSend: true })).toMatchObject({ kind: `waiting`, until: undefined });
    expect(at({ pending: card() })).toMatchObject({ kind: `held`, until: undefined });
    expect(at({ pending: { ...card(), unsure: true } })).toMatchObject({ kind: `waiting`, until: undefined });
});

test(`said over the card, words join it as they come and a word to the card presses its button instead`, () => {
    const over = (words: string): WakeMoment | undefined => at({ pending: card(), waitsForSend: true, mode: `adding`, addressed: { words, settled: false, name: `Teni` } });
    expect(over(`and run the tests`)).toMatchObject({ kind: `hearing`, written: `Fix the build.`, guess: `and run the tests`, presses: undefined });
    expect(over(`send it`)).toMatchObject({ written: `Fix the build.`, guess: ``, presses: `send` });
    expect(over(`never mind`)).toMatchObject({ guess: ``, presses: `cancel` });
});

test(`the name is needed again once the card stops taking more`, () => {
    expect(at({ pending: card(), waitsForSend: true, mode: `adding` })?.open).toBe(true);
    expect(at({ pending: card(), waitsForSend: true, mode: `wake` })?.open).toBe(false);
});

test(`speech before the sandbox can hear shows at once, and switching on shows the wait and then that it hears`, () => {
    expect(at({ readiness: { state: `loading` }, held: true })?.kind).toBe(`warming`);
    expect(at({ readiness: { state: `downloading`, share: 0.4 }, news: `on` })?.kind).toBe(`warming`);
    expect(at({ news: `on` })?.kind).toBe(`ready`);
});

test(`words that went nowhere, a reply that needs no name, and a microphone that cannot hear each say so`, () => {
    expect(at({ missed: { why: `lost`, words: `fix the` } })).toMatchObject({ kind: `missed`, written: `fix the` });
    expect(at({ mode: `following`, modeUntil: 9 })).toMatchObject({ kind: `following`, open: true, lit: false, until: 9 });
    expect(at({ phase: `blocked` })?.kind).toBe(`blocked`);
    expect(at({ phase: `failed`, news: `stopped` })?.kind).toBe(`stopped`);
    expect(at({ phase: `failed` })).toBeUndefined();
});

test(`the agent's turn and the person's are one moment: what it asks stands from the voice to the answer`, () => {
    const asks = { question: `Which store?`, options: [`Redis`, `Postgres`] };
    expect(at({ talking: true, asks })).toMatchObject({ kind: `speaking`, written: `Which store?`, options: [`Redis`, `Postgres`], lit: false });
    expect(at({ mode: `following`, modeUntil: 9, modeSpan: 20, asks })).toMatchObject({ kind: `following`, written: `Which store?`, options: [`Redis`, `Postgres`], open: true, until: 9, span: 20 });
    // The person's own words take its place, and where they went gives way to what is asked next.
    expect(at({ mode: `following`, asks, addressed: { words: `redis`, settled: false, name: undefined } })).toMatchObject({ kind: `hearing`, written: ``, guess: `redis`, options: [] });
    expect(at({ talking: true, asks, sent: { text: `Redis`, to: NEW, id: `a`, at: 0 } })?.kind).toBe(`speaking`);
    expect(at({ talking: true })).toMatchObject({ kind: `speaking`, written: `` });
});

test(`words a spoken "cancel" dropped are shown until something else is said`, () => {
    expect(at({ cancelled: card() })).toMatchObject({ kind: `cancelled`, written: `Fix the build.` });
    // A question still open takes the next try without the name, which hides no way back.
    expect(at({ cancelled: card(), mode: `following`, modeUntil: 9 })).toMatchObject({ kind: `cancelled` });
    expect(at({ cancelled: card(), addressed: { words: `run`, settled: false, name: undefined } })).toMatchObject({ kind: `hearing` });
});

test(`a guess is sure of the words the guess before it had, up to the first that changed`, () => {
    expect(agreed(``, `fix the`)).toBe(0);
    expect(agreed(`fix the`, `fix the build`)).toBe(2);
    expect(agreed(`fix the bill and`, `fix the build and run`)).toBe(2);
    expect(agreed(`fix the build`, `fix the`)).toBe(2);
});

test(`words are cut without losing a character of the text`, () => {
    const text = `Fix the build,\n then  run it. `;
    expect(wordsOf(text).join(``)).toBe(text);
    expect(wordsOf(``)).toEqual([]);
});

test(`"new session" over a card with one place to go is more of the request, and with another it is a word to the card`, () => {
    const home = { route: { kind: `continue`, id: `home`, why: `home` }, title: `Home` } as const;
    const over = (pending: PendingWake): WakeMoment | undefined => at({ pending, mode: `adding`, addressed: { words: `new session`, settled: false, name: undefined } });
    expect(over({ ...card(), to: home })).toMatchObject({ guess: `new session`, presses: undefined });
    expect(over({ ...card(), to: home, instead: NEW })).toMatchObject({ guess: ``, presses: `instead` });
});
