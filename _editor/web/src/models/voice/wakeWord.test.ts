import { askedForNew, cardWord, soundAlike, wakeCalled, wakeHeard, wakeKept } from "./wakeWord";

// Pins what counts as being called by name: one of the names first (after a "hey" at most), however the model spelled or
// inflected it, and the request kept as the transcript wrote it; a name said in passing is talk, not a call.

describe(`wakeHeard`, () => {
    test(`the request is what follows the name, punctuation between them gone`, () => {
        expect(wakeHeard(`Leon, fix the build.`, [`Leon`])).toEqual({ name: `Leon`, request: `fix the build.` });
        expect(wakeHeard(`Leon fix the build`, [`Leon`])).toEqual({ name: `Leon`, request: `fix the build` });
        expect(wakeHeard(`leon: what's left?`, [`Leon`])).toEqual({ name: `Leon`, request: `what's left?` });
    });

    test(`the name on its own is a call with nothing asked yet`, () => {
        expect(wakeHeard(`Leon.`, [`Leon`])).toEqual({ name: `Leon`, request: `` });
        expect(wakeHeard(`Leon?`, [`Leon`])).toEqual({ name: `Leon`, request: `` });
    });

    test(`the model's other spellings of the name still call it`, () => {
        for (const heard of [`Léon, napraw build`, `Leone, napraw build`, `LEON napraw build`, `Le on, napraw build`]) {
            expect(wakeHeard(heard, [`Leon`])).toEqual({ name: `Leon`, request: `napraw build` });
        }
    });

    test(`an inflected name calls it (Polish says "Leonie"), a longer name does not`, () => {
        expect(wakeHeard(`Leonie, sprawdź testy`, [`Leon`])).toEqual({ name: `Leon`, request: `sprawdź testy` });
        expect(wakeHeard(`Leona zapytaj`, [`Leon`])).toEqual({ name: `Leon`, request: `zapytaj` });
        expect(wakeHeard(`Leonard, fix it`, [`Leon`])).toBeUndefined();
        expect(wakeHeard(`Leonardo said so`, [`Leon`])).toBeUndefined();
    });

    test(`one opener before the name is allowed`, () => {
        expect(wakeHeard(`Hey Leon, what changed?`, [`Leon`])).toEqual({ name: `Leon`, request: `what changed?` });
        expect(wakeHeard(`Hej Leon, co się zmieniło?`, [`Leon`])).toEqual({ name: `Leon`, request: `co się zmieniło?` });
        expect(wakeHeard(`OK Leon open the logs`, [`Leon`])).toEqual({ name: `Leon`, request: `open the logs` });
    });

    test(`a Polish opener is one too, as the model spells it`, () => {
        // Parakeet writes a Polish "OK" as "Okej".
        expect(wakeHeard(`Okej, Leon.`, [`Leon`])).toEqual({ name: `Leon`, request: `` });
        expect(wakeHeard(`Dobra Leon, napraw build`, [`Leon`])).toEqual({ name: `Leon`, request: `napraw build` });
        expect(wakeHeard(`Słuchaj, Leon, co dalej?`, [`Leon`])).toEqual({ name: `Leon`, request: `co dalej?` });
    });

    test(`the name written in Cyrillic still calls it`, () => {
        // Parakeet now and then takes Polish for Russian and writes it so.
        expect(wakeHeard(`Леон, направ будет.`, [`Leon`])).toEqual({ name: `Leon`, request: `направ будет.` });
        expect(wakeHeard(`Леон`, [`Leon`])).toEqual({ name: `Leon`, request: `` });
        expect(wakeHeard(`Джарвис, deploy`, [`Jarvis`])).toEqual({ name: `Jarvis`, request: `deploy` });
        expect(wakeHeard(`Лимон`, [`Leon`])).toBeUndefined();
    });

    test(`a name said in passing is not a call`, () => {
        expect(wakeHeard(`I told Leon yesterday`, [`Leon`])).toBeUndefined();
        expect(wakeHeard(`Hey, so I think Leon is right`, [`Leon`])).toBeUndefined();
        expect(wakeHeard(``, [`Leon`])).toBeUndefined();
        // A four-letter name has too many neighbours to forgive a letter of.
        for (const near of [`Lemon tart recipe`, `Lion king`, `Neon lights`, `Lean on me`]) {
            expect(wakeHeard(near, [`Leon`])).toBeUndefined();
        }
    });

    test(`a wake word of several words matches however the model joined them`, () => {
        expect(wakeHeard(`Hey Jarvis, deploy`, [`Hey Jarvis`])).toEqual({ name: `Hey Jarvis`, request: `deploy` });
        expect(wakeHeard(`Heyjarvis deploy`, [`Hey Jarvis`])).toEqual({ name: `Hey Jarvis`, request: `deploy` });
        expect(wakeHeard(`Jarvis deploy`, [`Hey Jarvis`])).toBeUndefined();
    });

    test(`a short word is matched exactly, since a few letters have too many neighbours`, () => {
        expect(wakeHeard(`Max, run it`, [`Max`])).toEqual({ name: `Max`, request: `run it` });
        expect(wakeHeard(`Mac, run it`, [`Max`])).toBeUndefined();
    });

    test(`a longer word forgives a letter the model got wrong`, () => {
        expect(wakeHeard(`Jarvus, deploy`, [`Jarvis`])).toEqual({ name: `Jarvis`, request: `deploy` });
        expect(wakeHeard(`Jervus, deploy`, [`Jarvis`])).toBeUndefined();
    });
});

describe(`wakeCalled`, () => {
    test.each([
        [`Leon, fix the build.`, `fix the build.`],
        // As the sandbox's model wrote these down, 2026-12-26: a call after some thinking, and one after other talk.
        [`Okay, so, um, Leon, what is the weather today?`, `what is the weather today?`],
        [`No dobra, to może, Leon, jaka jest dzisiaj pogoda?`, `jaka jest dzisiaj pogoda?`],
        [`That was a good idea. Leon run the tests again.`, `run the tests again.`],
        [`To był dobry pomysł. Leon.`, ``],
    ])(`"%s" calls the agent`, (text, request) => {
        expect(wakeCalled(text, [`Leon`])).toEqual({ name: `Leon`, request });
    });

    test.each([
        `I told Leon about it yesterday.`,
        `Mówiłem o tym Leonowi wczoraj.`,
        `That was a good idea, Leon.`,
        `Thanks, Leon, bye.`,
        `Leonard called about the invoice.`,
        `We met Anna and Leon at the station.`,
    ])(`"%s" does not`, (text) => {
        expect(wakeCalled(text, [`Leon`])).toBeUndefined();
    });
});

test(`a greeting the model misheard still calls the agent once the phrase is over, and nobody talked about does`, () => {
    const whole = (text: string): boolean => wakeCalled(text, [`Leon`], true) !== undefined;
    expect([`Tay Leon.`, `Is Leon`, `Ech, Leon.`].map(whole)).toEqual([true, true, true]);
    expect([`For Leon.`, `Dla Leona.`, `Is Leon coming?`, `Maybe Leon.`, `Is lemon.`].map(whole)).toEqual([false, false, false, false, false]);
    expect(wakeCalled(`Is Leon`, [`Leon`])).toBeUndefined();
});

// 2026-12-30: 180 clips of Teni called and 612 of talk that opens on words like it, as the sandbox's model wrote them down.
describe(`the name a sandbox starts with`, () => {
    const called = (text: string): string | undefined => wakeCalled(text, [`Teni`], true)?.request;

    test(`is heard in the model's other spellings of it`, () => {
        expect(
            [
                `Okay, Tenny, open a pull request.`,
                `Hey Tanny, what's the weather today?`,
                `Tinny, fix the build.`,
                `Tani, naprawdę bólt.`,
                `Tej teni, jaka jest dzisiaj pogoda?`,
                `Tej tyni jaka jest dzisiaj pogoda`,
                `Tani.`,
            ].map(called),
        ).toEqual([
            `open a pull request.`,
            `what's the weather today?`,
            `fix the build.`,
            `naprawdę bólt.`,
            `jaka jest dzisiaj pogoda?`,
            `jaka jest dzisiaj pogoda`,
            ``,
        ]);
    });

    test(`is not in a sentence that opens on words like it`, () => {
        for (const talk of [
            `Ten i tamten są do wymiany.`,
            `Ten i ten, bo proszę.`,
            `Tenis jest dzisiaj wieczorem.`,
            `Tennis is on tonight.`,
            `Tani bilet do Krakowa`,
            `Tony, can you pass me the salt?`,
            `Denny, are you coming?`,
            `Tenth floor please`,
            `Then I told him about it.`,
        ]) {
            expect(called(talk)).toBeUndefined();
        }
    });

    test(`in two pieces waits for the pause behind it, which a phrase still being said may not have`, () => {
        expect(called(`Ten i, napraw build`)).toBe(`napraw build`);
        expect(called(`Ten i`)).toBe(``);
        expect(wakeCalled(`Ten i`, [`Teni`])).toBeUndefined();
    });
});

describe(`several names`, () => {
    const NAMES = [`Teni`, `Max`, `Kira`];

    test(`the one called is said as its role spells it`, () => {
        expect(wakeCalled(`Hey Tenny, fix the build`, NAMES)).toEqual({ name: `Teni`, request: `fix the build` });
        expect(wakeCalled(`Maks, sprawdź testy`, NAMES)).toEqual({ name: `Max`, request: `sprawdź testy` });
        expect(wakeCalled(`Kiro, co dalej?`, NAMES)).toEqual({ name: `Kira`, request: `co dalej?` });
        expect(wakeCalled(`Ada, co dalej?`, NAMES)).toBeUndefined();
        expect(wakeCalled(`Teni.`, [])).toBeUndefined();
    });

    test(`of two it could be, it is the one spelled nearest`, () => {
        expect(wakeCalled(`Jarvis, deploy`, [`Jervis`, `Jarvis`])?.name).toBe(`Jarvis`);
        expect(wakeCalled(`Jervis, deploy`, [`Jarvis`, `Jervis`])?.name).toBe(`Jervis`);
    });

    test(`two are too alike when one would be taken for the other`, () => {
        const pairs: readonly (readonly [string, string])[] = [[`Teni`, `Tenny`], [`Teni`, `Tina`], [`Teni`, `Teno`], [`Max`, `Maks`], [`Kira`, `Kiro`], [`Leon`, `Léon`], [`Teni`, `Leon`], [`Teni`, `Max`], [`Kira`, `Ola`]];
        expect(pairs.map(([one, other]) => soundAlike(one, other))).toEqual([true, false, true, true, true, true, false, false, false]);
    });
});

// 2026-12-26: "Leon, co słychać?" was up on the screen, the last hearing wrote "No, co słychać.", and the request was thrown away.
test(`a request already read off the screen stands when only its name was lost from the last hearing`, () => {
    const kept: readonly [string, string, string | undefined][] = [
        [`No, co słychać.`, `co słychać?`, `co słychać.`],
        [`Play on, fix the build and run it.`, `fix the build`, `fix the build and run it.`],
        [`Fix the build.`, `fix the build.`, `Fix the build.`],
        [`No.`, ``, ``],
        [``, ``, ``],
        [`Lean on me when you're not strong.`, ``, undefined],
        [`Lean on me when you're not strong.`, `on`, undefined],
        [`Let us talk about something else entirely.`, `fix the build`, undefined],
    ];
    expect(kept.map(([text, guessed]) => wakeKept(text, guessed)?.request)).toEqual(kept.map(([, , request]) => request));
});

test(`a few words over the card are a word to it only when they are all that was said`, () => {
    expect([`Send it.`, `Wyślij`, `never mind`, `Nieważne.`, `nowa sesja`].map(cardWord)).toEqual([`send`, `send`, `cancel`, `cancel`, `instead`]);
    expect([`send it to Ada`, `stop the server`, `no tests yet`, ``].map(cardWord)).toEqual([undefined, undefined, undefined, undefined]);
});

describe(`askedForNew`, () => {
    test(`"new session" and its kin ask for a new one, and are taken off the request`, () => {
        expect(askedForNew(`new session, fix the build`)).toEqual({ request: `fix the build` });
        expect(askedForNew(`New chat: what is left`)).toEqual({ request: `what is left` });
        expect(askedForNew(`nowa sesja, sprawdź testy`)).toEqual({ request: `sprawdź testy` });
        expect(askedForNew(`nową rozmowę: napisz plan`)).toEqual({ request: `napisz plan` });
        expect(askedForNew(`neuer Chat bitte`)).toEqual({ request: `bitte` });
    });

    test(`"new" alone asks for an empty one`, () => {
        expect(askedForNew(`new`)).toEqual({ request: `` });
        expect(askedForNew(`Nowa.`)).toEqual({ request: `` });
    });

    test(`a request that only happens to say "new" is not asking for a session`, () => {
        expect(askedForNew(`new tests are failing, fix them`)).toBeUndefined();
        expect(askedForNew(`add a new session timeout`)).toBeUndefined();
        expect(askedForNew(``)).toBeUndefined();
    });
});
