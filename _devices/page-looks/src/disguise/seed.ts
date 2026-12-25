// WHERE THE DISGUISE'S NUMBERS COME FROM: one secret of the browser's, new each time it starts, and the site. A site is told
// the same all the while, or it would know a disguise by its changing; another is told something else, so what the two saw
// cannot be put side by side. SHA-256, since a site that reads its own numbers must not come by the secret, and with it by
// everyone else's.

const roots = (): { start: number[]; round: number[] } => {
    const primes: number[] = [];
    for (let at = 2; primes.length < 64; at += 1) {
        if (primes.every((prime) => at % prime !== 0)) {
            primes.push(at);
        }
    }
    const fraction = (root: number): number => ((root - Math.floor(root)) * 2 ** 32) | 0;
    return { start: primes.slice(0, 8).map((prime) => fraction(Math.sqrt(prime))), round: primes.map((prime) => fraction(Math.cbrt(prime))) };
};

const turned = (word: number, by: number): number => (word >>> by) | (word << (32 - by));

/** The SHA-256 of `text`, as eight numbers. */
export const digest = (text: string): Uint32Array => {
    const { start, round } = roots();
    const bytes = new TextEncoder().encode(text);
    const blocks = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
    blocks.set(bytes);
    blocks[bytes.length] = 0x80;
    const view = new DataView(blocks.buffer);
    view.setUint32(blocks.length - 4, bytes.length * 8);
    const hash = Int32Array.from(start);
    const words = new Int32Array(64);
    const word = (at: number): number => words[at] ?? 0;
    for (let block = 0; block < blocks.length; block += 64) {
        for (let at = 0; at < 64; at += 1) {
            if (at < 16) {
                words[at] = view.getInt32(block + at * 4);
                continue;
            }
            const [near, far] = [word(at - 2), word(at - 15)];
            const first = turned(far, 7) ^ turned(far, 18) ^ (far >>> 3);
            const second = turned(near, 17) ^ turned(near, 19) ^ (near >>> 10);
            words[at] = word(at - 16) + first + word(at - 7) + second;
        }
        // SAFETY: `hash` is made of eight and never grows.
        let [a, b, c, d, e, f, g, h] = hash as unknown as [number, number, number, number, number, number, number, number];
        for (let at = 0; at < 64; at += 1) {
            const one = (h + (turned(e, 6) ^ turned(e, 11) ^ turned(e, 25)) + ((e & f) ^ (~e & g)) + (round[at] ?? 0) + word(at)) | 0;
            const two = ((turned(a, 2) ^ turned(a, 13) ^ turned(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
            [a, b, c, d, e, f, g, h] = [(one + two) | 0, a, b, c, (d + one) | 0, e, f, g];
        }
        [a, b, c, d, e, f, g, h].forEach((part, at) => (hash[at] = (hash[at] ?? 0) + part));
    }
    return new Uint32Array(hash.buffer);
};

/** Numbers one after another, the same each time for the same four (sfc32). */
export const dice = (one: number, two: number, three: number, four: number): (() => number) => {
    let [a, b, c, count] = [one | 0, two | 0, three | 0, four | 0];
    const next = (): number => {
        const rolled = (a + b + count) | 0;
        count = (count + 1) | 0;
        a = b ^ (b >>> 9);
        b = (c + (c << 3)) | 0;
        c = ((c << 21) | (c >>> 11)) + rolled;
        return rolled >>> 0;
    };
    for (let at = 0; at < 12; at += 1) {
        next();
    }
    return next;
};

const SHARED = new Set([`ac`, `co`, `com`, `edu`, `gov`, `net`, `org`]);

/** What the pages of `host` and of its other names have in common: `shop.com.pl` of `www.shop.com.pl`. A sign-in on a name of
 *  its own must find the same computer as the site it is for. */
export const domainOf = (host: string): string => {
    const names = host.split(`.`);
    if (names.length < 3 || /^[\d.]+$|:/.test(host)) {
        return host;
    }
    const isShared = names.at(-1)?.length === 2 && SHARED.has(names.at(-2) ?? ``);
    return names.slice(isShared ? -3 : -2).join(`.`);
};
