// SUMS IN THE ADDRESS BAR (2026-12-29): `12*34`, `(3 + 4) / 2`, `15% of 80`, worked out here as they are typed. Nothing is sent
// anywhere for them.
//
// Much of what looks like a sum is none: `24/7`, `7-11`, `1920x1080`, a date, a phone number. Those are worked out too, but only
// what can hardly be meant as anything else is `sure`, which is what Enter goes by (rank.ts).

export interface Sum {
    /** As it is read, in the reader's own way of writing numbers. */
    readonly shown: string;
    /** As it is copied: the same, with nothing between its thousands. */
    readonly plain: string;
    readonly sure: boolean;
}

type Mark = `+` | `-` | `*` | `/` | `x` | `^` | `%` | `(` | `)` | `of`;
type Token = number | Mark;

const MARKS: ReadonlyMap<string, Mark> = new Map([
    ...([`+`, `-`, `*`, `/`, `x`, `^`, `%`, `(`, `)`, `of`] as const).map((mark): [string, Mark] => [mark, mark]),
    [`−`, `-`],
    [`–`, `-`],
    [`×`, `*`],
    [`·`, `*`],
    [`÷`, `/`],
    // "15% of 80", in the languages this app speaks.
    [`von`, `of`],
    [`de`, `of`],
    [`z`, `of`],
    [`ze`, `of`],
]);
const TOKEN = /\s*(?:(\d(?:[\d.,'’ ]*\d)?|[.,]\d+)|(of|von|de|ze?|[-+*/x^%()−–×·÷]))\s*/iuy;
const DATE = /^\d{1,4}([-/.])\d{1,2}\1\d{1,4}$/u;
const THOUSANDS = /^\d{1,3}([.,'’ ])\d{3}(?:\1\d{3})*$/u;
/** Longer than any sum somebody types, and short enough to be worked out on every key. */
const MAX_LENGTH = 120;
/** Past it a number is no longer kept to the last digit. */
const MAX_VALUE = 1e15;
const DIGITS = 12;

/** What `written` says, where `group` stands between thousands: `1,000` is a thousand in English and one in Polish. */
const numberOf = (written: string, group: string): number => {
    const marks = [...written].filter((char) => char === `.` || char === `,`);
    const last = marks.at(-1);
    const isThousand = marks.length === 1 && last === group && THOUSANDS.test(written);
    const isPoint = last !== undefined && marks.indexOf(last) === marks.length - 1 && !isThousand;
    const point = isPoint ? written.lastIndexOf(last) : written.length;
    const whole = written.slice(0, point);
    return /^\d*$/u.test(whole) || THOUSANDS.test(whole) ? Number(`${whole.replaceAll(/\D/gu, ``)}.${written.slice(point + 1)}`) : Number.NaN;
};

const tokensOf = (text: string, group: string): readonly Token[] | undefined => {
    const tokens: Token[] = [];
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < text.length) {
        const [, digits, mark] = TOKEN.exec(text) ?? [];
        const token = digits === undefined ? MARKS.get(mark?.toLowerCase() ?? ``) : numberOf(digits, group);
        if (token === undefined || Number.isNaN(token)) {
            return undefined;
        }
        tokens.push(token);
    }
    return tokens;
};

interface Part {
    readonly value: number;
    /** So many of a hundred: of what it is taken from or added to. */
    readonly percent: boolean;
}

const plainly = ({ value, percent }: Part): number => (percent ? value / 100 : value);

/** Reads what it is given once, front to back; what is no sum is NaN. */
class Reader {
    private at = 0;

    constructor(private readonly tokens: readonly Token[]) {}

    whole(): number {
        const value = plainly(this.sum());
        return this.at === this.tokens.length ? value : Number.NaN;
    }

    private takes<M extends Mark>(...marks: readonly M[]): M | undefined {
        const next = marks.find((mark) => mark === this.tokens[this.at]);
        this.at += next === undefined ? 0 : 1;
        return next;
    }

    private sum(): Part {
        let left = this.product();
        for (let mark = this.takes(`+`, `-`); mark !== undefined; mark = this.takes(`+`, `-`)) {
            const right = this.product();
            const by = right.percent && !left.percent ? (left.value * right.value) / 100 : right.value;
            left = { value: mark === `+` ? left.value + by : left.value - by, percent: left.percent && right.percent };
        }
        return left;
    }

    private product(): Part {
        let left = this.signed();
        for (let mark = this.takes(`*`, `/`, `x`, `of`); mark !== undefined; mark = this.takes(`*`, `/`, `x`, `of`)) {
            // Only a part is `of` something.
            const from = mark === `of` && !left.percent ? Number.NaN : plainly(left);
            const by = plainly(this.signed());
            left = { value: mark === `/` ? from / by : from * by, percent: false };
        }
        return left;
    }

    private signed(): Part {
        if (this.takes(`-`) !== undefined) {
            const { value, percent } = this.signed();
            return { value: -value, percent };
        }
        const base = this.one();
        return this.takes(`^`) === undefined ? base : { value: plainly(base) ** plainly(this.signed()), percent: false };
    }

    private one(): Part {
        const token = this.tokens[this.at++];
        let value = Number.NaN;
        if (typeof token === `number`) {
            value = token;
        } else if (token === `(`) {
            value = plainly(this.sum());
            value = this.takes(`)`) === undefined ? Number.NaN : value;
        }
        return { value, percent: this.takes(`%`) !== undefined };
    }
}

const isSum = (tokens: readonly Token[]): boolean =>
    tokens.some((token, at) => at > 0 && typeof token === `string` && token !== `%` && token !== `(` && token !== `)`);
const isPlain = (token: Token): boolean => token === `+` || token === `*` || token === `^` || token === `of` || token === `(`;

/** What `text` comes to, where it is a sum. An `=` before it says that it is one. */
export const sumOf = (text: string, locale: string): Sum | undefined => {
    const typed = text.trim();
    const isSaid = typed.startsWith(`=`);
    const said = (isSaid ? typed.slice(1) : typed.replace(/=$/u, ``)).trim().replaceAll(/[\u00A0\u202F]/gu, ` `);
    if (said.length > MAX_LENGTH || !/\d/u.test(said) || DATE.test(said)) {
        return undefined;
    }
    // allow(format-tiers): reads how the reader's language groups digits, and shows nothing.
    const group = new Intl.NumberFormat(locale).formatToParts(1_234_567).find(({ type }) => type === `group`)?.value ?? `,`;
    const tokens = tokensOf(said, group);
    if (tokens === undefined || !isSum(tokens)) {
        return undefined;
    }
    const value = Number(new Reader(tokens).whole().toPrecision(DIGITS));
    if (!Number.isFinite(value) || Math.abs(value) >= MAX_VALUE) {
        return undefined;
    }
    // Never "-0".
    const written = (useGrouping: boolean): string =>
        // allow(format-tiers): in the reader's language, with every digit it has, and once bare to be pasted: the kit's round.
        new Intl.NumberFormat(locale, { maximumSignificantDigits: DIGITS, useGrouping }).format(value + 0);
    return { shown: written(true), plain: written(false), sure: isSaid || tokens.some(isPlain) };
};
