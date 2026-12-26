// Whether a heard phrase was said to the agent by name, and what was asked of it: "Leon, fix the build" is the wake word
// and the request "fix the build". Read off the sandbox model's own transcript of the phrase, so the word has to stand
// where a call puts it: first in the phrase or in a sentence of it (after a "hey" or an "um, okay" at most), or set off by
// commas. A name said in passing ("I told Leon yesterday") is talk, not a call. The model writes a name the way it heard it
// ("Léon", "Leone", "Le on"), so accents, inflections and a split are forgiven, and a longer word is matched within a letter
// or two.
// Pure: the listener (useWakeListener.ts) and the router (wakeRoute.ts) are the ones that act on it.

/** What follows the wake word: the request, as the transcript wrote it, or "" for the name said on its own. */
export interface WakeHeard {
    readonly request: string;
}

// The openers a person puts before a name ("Hey Leon", "Hej Leon", "OK Leon"), in the languages the model hears best, as
// the model spells them: Parakeet writes a Polish "OK" as "Okej".
const OPENERS: ReadonlySet<string> = new Set([
    `hey`,
    `hi`,
    `hello`,
    `ok`,
    `okay`,
    `okej`,
    `okey`,
    `hej`,
    `ej`,
    `dobra`,
    `sluchaj`,
    `halo`,
    `hallo`,
    `hola`,
    `oye`,
    `yo`,
    `ey`,
    `eh`,
]);

// Cyrillic as Latin letters, so a name the model wrote in the wrong script is still the name. Parakeet guesses the
// language from the sound, and it now and then writes a Polish phrase as Russian ("Леон, направ будет"). Applied after
// accents are gone, so й, ё and ї arrive as и, е and і.
const CYRILLIC = new Map(
    Object.entries({
        а: `a`,
        б: `b`,
        в: `v`,
        г: `g`,
        ґ: `g`,
        д: `d`,
        е: `e`,
        є: `e`,
        ж: `zh`,
        з: `z`,
        и: `i`,
        і: `i`,
        к: `k`,
        л: `l`,
        м: `m`,
        н: `n`,
        о: `o`,
        п: `p`,
        р: `r`,
        с: `s`,
        т: `t`,
        у: `u`,
        ў: `u`,
        ф: `f`,
        х: `h`,
        ц: `c`,
        ч: `ch`,
        ш: `sh`,
        щ: `shch`,
        ъ: ``,
        ы: `y`,
        ь: ``,
        э: `e`,
        ю: `yu`,
        я: `ya`,
    }),
);
// Polish ł is a letter of its own to Unicode, not an l with an accent, so NFKD leaves it: "Słuchaj" is "sluchaj" here.
const latin = (text: string): string =>
    text
        .replaceAll(`ł`, `l`)
        .replaceAll(/дж/gu, `j`)
        .replaceAll(/[Ѐ-ӿ]/gu, (letter) => CYRILLIC.get(letter) ?? letter);

// What a person says before they get to the point. The model writes these down like any other word, and a name after them
// is still a call.
const FILLERS: ReadonlySet<string> = new Set([
    ...OPENERS,
    `um`,
    `uh`,
    `uhm`,
    `hm`,
    `hmm`,
    `mm`,
    `mhm`,
    `yeah`,
    `yes`,
    `so`,
    `and`,
    `well`,
    `right`,
    `alright`,
    `now`,
    `great`,
    `please`,
    `no`,
    `to`,
    `tak`,
    `wiec`,
    `a`,
    `i`,
    `dobrze`,
    `prosze`,
    `also`,
    `gut`,
    `bueno`,
    `bon`,
    `alors`,
]);
const FILLERS_MAX = 3;

// One word of the transcript, where it sits, so the request keeps the transcript's own casing and punctuation.
interface Word {
    readonly folded: string;
    readonly start: number;
    readonly end: number;
}

/** Lowercased, accents gone, ł and Cyrillic as Latin: how a heard word and the wake word are compared ("Léon" and "Леон" are "leon"). */
const foldWord = (text: string): string => latin(text.normalize(`NFKD`).replaceAll(/\p{M}/gu, ``).toLowerCase()).replaceAll(/['’-]/gu, ``);

const wordsOf = (text: string): Word[] =>
    Array.from(text.matchAll(/[\p{L}\p{M}\p{N}'’-]+/gu), (match) => ({
        folded: foldWord(match[0]),
        start: match.index,
        end: match.index + match[0].length,
    })).filter((word) => word.folded !== ``);

// Edit distance, for words a dozen letters long at most: the plain table is cheaper than anything clever.
const distance = (a: string, b: string): number => {
    let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i += 1) {
        const current = [i];
        for (let j = 1; j <= b.length; j += 1) {
            current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        previous = current;
    }
    return previous[b.length] ?? Math.max(a.length, b.length);
};

// How far a heard spelling may stray from the word: none for a short one (four letters have too many neighbours: Leon
// is one letter from lean, lion, neon and lemon), one letter up to seven, two beyond.
const slack = (word: string): number => (word.length <= 4 ? 0 : word.length <= 7 ? 1 : 2);

// A name called is often inflected: Polish calls Leon "Leonie", and a model hears "Leona". Up to two letters after the
// whole word still call it; "Leonard" is someone else.
const INFLECTION = 2;

const sounds = (heard: string, target: string): boolean =>
    distance(heard, target) <= slack(target) || (target.length >= 4 && heard.startsWith(target) && heard.length - target.length <= INFLECTION);

/** The wake word as compared: its words run together ("Hey Leon" is "heyleon"), so a model that splits or joins them still matches. */
const joinedWord = (wake: string): string => wordsOf(wake).map((word) => word.folded).join(``);

const requestAfter = (text: string, end: number): string => text.slice(end).replace(/^[\s\p{P}]+/u, ``).trim();

// The wake word at the transcript's word `start`, joined or split however the model wrote it: where it ends, or undefined.
const wordAt = (words: readonly Word[], start: number, target: string, wakeWords: number): number | undefined => {
    // It may come out as one word more or one fewer than it has ("Le on", "Hey Leon" as "heyleon").
    for (let count = Math.max(1, wakeWords - 1); count <= wakeWords + 1 && start + count <= words.length; count += 1) {
        const said = words.slice(start, start + count);
        if (sounds(said.map((word) => word.folded).join(``), target)) {
            return said.at(-1)?.end;
        }
    }
    return undefined;
};

/**
 * The request in a phrase that opens with the wake word, or undefined for a phrase that does not: the wake word's own
 * words (joined or split however the model wrote them) are its first, after one opener at most.
 */
export const wakeHeard = (text: string, wake: string): WakeHeard | undefined => {
    const target = joinedWord(wake);
    if (target === ``) {
        return undefined;
    }
    const words = wordsOf(text);
    const wakeWords = wordsOf(wake).length;
    const starts = words[0] !== undefined && OPENERS.has(words[0].folded) && !OPENERS.has(target) ? [0, 1] : [0];
    for (const start of starts) {
        const end = wordAt(words, start, target, wakeWords);
        if (end !== undefined) {
            return { request: requestAfter(text, end) };
        }
    }
    return undefined;
};

const SENTENCE_END = /[.?!…]/u;
const SET_OFF = /[,;:–—]/u;

// A set of folded words or phrases, written a language to a line.
const listed = (...lines: readonly string[]): ReadonlySet<string> => new Set(lines.flatMap((line) => line.split(`|`)));

// What stands before a name when it is talked about, in the languages the model hears best: "for Leon" answers a question.
const ABOUT = listed(
    `for|with|from|by|of|was|like|the|my|our|your`,
    `dla|od|z|do|o|u|na|przy|moj|nasz|twoj`,
    `von|fur|mit|bei|mein|der|de|para|con|por|mi|el|pour|avec|chez|mon|le`,
);
// A greeting run into the name is written down as some other short word: "Hej Leon" came back as "Tay Leon." and "Is Leon.".
const GREETING_MAX = 4;

// The whole of a phrase is the name behind one short word that is none of a name's own company: a "hey" misheard.
const greeted = (words: readonly Word[], target: string, wakeWords: number): boolean => {
    const first = words[0]?.folded ?? ``;
    return first !== `` && first.length <= GREETING_MAX && !ABOUT.has(first) && wordAt(words, 1, target, wakeWords) === words.at(-1)?.end;
};

/**
 * The request in a phrase nobody was expected to say to the agent, where the wake word is called anywhere in it: at its
 * start or a sentence's, after a filler or three, or set off by commas with a request behind it ("so maybe, Leon, what is
 * the weather"). Everything before the word was not said to the agent. `whole` is a phrase that is over: only then does the
 * name behind a word nobody could make out call the agent, since "is Leon" may go on to be "is Leon coming".
 */
export const wakeCalled = (text: string, wake: string, whole = false): WakeHeard | undefined => {
    const target = joinedWord(wake);
    if (target === ``) {
        return undefined;
    }
    const words = wordsOf(text);
    const wakeWords = wordsOf(wake).length;
    // How many fillers in a row led here from a sentence's start; undefined once a word that is none was said.
    let fillers: number | undefined = 0;
    for (const [start, word] of words.entries()) {
        const gap = start === 0 ? `` : text.slice(words[start - 1]?.end ?? 0, word.start);
        if (SENTENCE_END.test(gap)) {
            fillers = 0;
        }
        const end = wordAt(words, start, target, wakeWords);
        if (end !== undefined) {
            const request = requestAfter(text, end);
            const aside = SET_OFF.test(gap) && /^\s*\p{P}/u.test(text.slice(end)) && wordsOf(request).length > 1;
            if (fillers !== undefined || aside) {
                return { request };
            }
        }
        fillers = fillers !== undefined && fillers < FILLERS_MAX && FILLERS.has(word.folded) ? fillers + 1 : undefined;
    }
    return whole && greeted(words, target, wakeWords) ? { request: `` } : undefined;
};

// The most words a misheard name takes up in front of the request ("Hej Le on, …"), and the least a request can be told by.
const LOST_NAME_MAX = 3;
const TELLING_LETTERS = 4;

/**
 * The request in a phrase whose last hearing lost the name a running guess had caught ("Leon, co słychać?" ending as "No, co
 * słychać."), where all else is what was guessed: `guessed` is the request the person has been reading on their screen, ""
 * for the name alone so far. Undefined where the phrase turned out to say something else.
 */
export const wakeKept = (text: string, guessed: string): WakeHeard | undefined => {
    const words = wordsOf(text);
    const asked = wordsOf(guessed);
    if (asked.length === 0) {
        return words.length <= 1 ? { request: `` } : undefined;
    }
    const wanted = asked.map((word) => word.folded).join(``);
    if (wanted.length < TELLING_LETTERS) {
        return undefined;
    }
    for (let lead = 0; lead <= LOST_NAME_MAX && lead + asked.length <= words.length; lead += 1) {
        const said = words
            .slice(lead, lead + asked.length)
            .map((word) => word.folded)
            .join(``);
        if (distance(said, wanted) <= wanted.length / 5) {
            return { request: requestAfter(text, words[lead - 1]?.end ?? 0) };
        }
    }
    return undefined;
};

/** What a few words said over the card ask of it, rather than add to it. */
export type CardWord = `send` | `cancel` | `instead`;

// Matched whole, folded: "send it to the team" is a request, "send it" is the card's.
const CARD_WORDS: Readonly<Record<CardWord, ReadonlySet<string>>> = {
    send: listed(
        `send|send it|send that|go|go ahead|do it|yes|yes send it|ok send it|okay send it`,
        `wyslij|wyslij to|tak|tak wyslij|dawaj`,
        `senden|absenden|schick es|schick es ab|ja`,
        `envia|envialo|enviar|si|envoie|envoie le|envoyer|oui`,
    ),
    cancel: listed(
        `cancel|cancel it|cancel that|never mind|nevermind|forget it|scratch that|stop|no`,
        `anuluj|anuluj to|niewazne|zapomnij|nie|nie wysylaj`,
        `abbrechen|vergiss es|stopp|nein`,
        `cancela|cancelar|olvidalo|dejalo|annule|annuler|laisse tomber|non`,
    ),
    instead: listed(
        `other one|the other one|new session|new session instead|in a new session`,
        `nowa sesja|w nowej sesji|neue sitzung|neuer chat|nueva sesion|nouvelle session`,
    ),
};

/** What these words ask of a card already up, or undefined for words that are more of the request. */
export const cardWord = (text: string): CardWord | undefined => {
    const said = wordsOf(text)
        .map((word) => word.folded)
        .join(` `);
    return ([`send`, `cancel`, `instead`] as const).find((does) => CARD_WORDS[does].has(said));
};

// "New session", "nowa sesja", "neuer Chat": asking for a fresh session outright, in the languages the model hears best.
const NEW = new Set([`new`, `nowa`, `nowy`, `nowe`, `nowej`, `neue`, `neuer`, `neues`, `neu`, `nueva`, `nuevo`, `nouvelle`, `nouveau`]);
const SESSION = new Set([
    `session`,
    `chat`,
    `conversation`,
    `task`,
    `agent`,
    `thread`,
    `sesja`,
    `sesje`,
    `sesji`,
    `rozmowa`,
    `rozmowe`,
    `czat`,
    `zadanie`,
    `watek`,
    `sitzung`,
    `unterhaltung`,
    `aufgabe`,
    `sesion`,
    `conversacion`,
    `tarea`,
    `discussion`,
    `tache`,
]);

/** A request that opens by asking for a new session, with those words taken off; undefined for any other. */
export const askedForNew = (request: string): WakeHeard | undefined => {
    const words = wordsOf(request);
    const first = words[0];
    if (first === undefined || !NEW.has(first.folded)) {
        return undefined;
    }
    const second = words[1];
    // "New" on its own asks for one with nothing in it yet; "new feature: …" is a request that happens to say "new".
    if (second === undefined) {
        return { request: `` };
    }
    if (!SESSION.has(second.folded)) {
        return undefined;
    }
    return { request: request.slice(second.end).replace(/^[\s\p{P}]+/u, ``).trim() };
};
