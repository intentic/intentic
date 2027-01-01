// WHAT SCRIPTLETS SHARE (../scriptlets.ts). Each is given to the page as text beside the scriptlet that names it in its
// `uses`, under its own name: so each is a \`function\`, called by that name, and reaches for nothing but the page and the
// helpers named with it.

// oxlint-disable-next-line typescript/no-explicit-any -- a page's own globals, which have no types here
export type Any = any;

/** What a needle finds: a text anywhere, or `/a pattern/`; `!` before it turns it round, and none finds everything. */
export function intenticFinder(needle?: string): (text: string) => boolean {
    const not = needle !== undefined && needle.startsWith(`!`);
    const wanted = (not ? needle.slice(1) : needle) ?? ``;
    if (wanted === ``) {
        return () => !not;
    }
    const pattern = /^\/(.+)\/([a-z]*)$/s.exec(wanted);
    let found = (text: string): boolean => text.includes(wanted);
    if (pattern !== null) {
        try {
            const made = new RegExp(pattern[1] ?? ``, (pattern[2] ?? ``).replace(/[gy]/g, ``));
            found = (text) => made.test(text);
        } catch {
            // not a pattern this engine reads: taken as the text it is.
        }
    }
    return (text) => found(text) !== not;
}

/** The error a stopped script ends with: a name of its own, which the page's console and error reports are spared. */
export function intenticStop(): () => never {
    const word = Math.random().toString(36).slice(2);
    const before = window.onerror;
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- only what this one returns keeps the console quiet
    window.onerror = function (...told: Any[]): Any {
        if (typeof told[0] === `string` && told[0].includes(word)) {
            return true;
        }
        return before?.apply(this, told as Any);
    };
    return () => {
        throw new ReferenceError(word);
    };
}

/** Meets `path` (`a.b.c`) from the window on, waiting at each part the page has not made yet; `met` is given its owner. */
export function intenticMeet(path: string, met: (owner: Any, name: string) => void): void {
    const walk = (owner: Any, parts: readonly string[]): void => {
        const [name, ...rest] = parts;
        if (name === undefined || owner === null || (typeof owner !== `object` && typeof owner !== `function`)) {
            return;
        }
        if (rest.length === 0) {
            met(owner, name);
            return;
        }
        const there = owner[name];
        if (there !== undefined && there !== null) {
            walk(there, rest);
            return;
        }
        const was = Object.getOwnPropertyDescriptor(owner, name);
        if (was !== undefined && was.configurable === false) {
            return;
        }
        let value = there;
        Object.defineProperty(owner, name, {
            configurable: true,
            enumerable: true,
            get: () => (was?.get === undefined ? value : was.get.call(owner)),
            set: (next) => {
                value = next;
                was?.set?.call(owner, next);
                walk(next, rest);
            },
        });
    };
    walk(window, path.split(`.`));
}

/** `owner[name]` stood in for by `apply`, still telling the page it is the engine's own. */
export function intenticWrap(owner: Any, name: string, apply: (run: Any, self: Any, args: Any[]) => unknown): void {
    const own = owner?.[name];
    if (typeof own === `function`) {
        owner[name] = new Proxy(own, { apply });
    }
}

/** `run` now, once the page is read (`interactive`), or once it is all there (`complete`). */
export function intenticWhen(state: string, run: () => void): void {
    const order = [`loading`, `interactive`, `complete`];
    const wanted = order.indexOf(state);
    if (order.indexOf(document.readyState) >= wanted) {
        run();
        return;
    }
    const heard = (): void => {
        if (order.indexOf(document.readyState) >= wanted) {
            document.removeEventListener(`readystatechange`, heard);
            run();
        }
    };
    document.addEventListener(`readystatechange`, heard);
}

/** `run` once the page is read, and with each change to it. */
export function intenticKeep(run: () => void, quitAfter?: string): void {
    let asked = false;
    const soon = (): void => {
        if (!asked) {
            asked = true;
            requestAnimationFrame(() => {
                asked = false;
                run();
            });
        }
    };
    const begin = (): void => {
        run();
        const watcher = new MutationObserver(soon);
        watcher.observe(document.documentElement, { attributes: true, childList: true, subtree: true });
        const patience = Number.parseInt(quitAfter ?? ``, 10);
        if (patience > 0) {
            setTimeout(() => watcher.disconnect(), patience);
        }
    };
    if (document.readyState === `loading`) {
        document.addEventListener(`DOMContentLoaded`, begin, { once: true });
    } else {
        begin();
    }
}

/** What a list may set a value to: nothing that could be a script, or an address. Undefined `is` means it may not. */
export function intenticValue(name?: string): { readonly is: Any } | undefined {
    const plain: Record<string, () => Any> = {
        undefined: () => undefined,
        false: () => false,
        true: () => true,
        null: () => null,
        "": () => ``,
        "''": () => ``,
        "[]": () => [],
        "{}": () => ({}),
        emptyArr: () => [],
        emptyObj: () => ({}),
        emptyStr: () => ``,
        noopFunc: () => function () {},
        trueFunc: () => () => true,
        falseFunc: () => () => false,
        throwFunc: () => () => {
            throw new Error(`Stopped`);
        },
        noopCallbackFunc: () => () => () => {},
        noopPromiseResolve: () => () => Promise.resolve(new Response()),
        noopPromiseReject: () => () => Promise.reject(new Error(`Stopped`)),
        yes: () => `yes`,
        no: () => `no`,
        on: () => `on`,
        off: () => `off`,
        NaN: () => Number.NaN,
        Infinity: () => Number.POSITIVE_INFINITY,
    };
    const wanted = name ?? ``;
    if (Object.hasOwn(plain, wanted)) {
        return { is: plain[wanted]?.() };
    }
    const number = Number(wanted);
    return /^-?\d+(?:\.\d+)?$/.test(wanted) && Math.abs(number) <= 0x7f_ff ? { is: number } : undefined;
}

/** What a list may keep for a site under a name: the answers a notice asks for, and small numbers. */
export function intenticAnswer(value?: string): string | undefined {
    const wanted = (value ?? ``).trim();
    const words = [
        `accept`,
        `reject`,
        `accepted`,
        `rejected`,
        `notaccepted`,
        `allow`,
        `disallow`,
        `deny`,
        `allowed`,
        `denied`,
        `approved`,
        `disapproved`,
        `checked`,
        `unchecked`,
        `dismiss`,
        `dismissed`,
        `enable`,
        `disable`,
        `enabled`,
        `disabled`,
        `essential`,
        `nonessential`,
        `forbidden`,
        `forever`,
        `hide`,
        `hidden`,
        `necessary`,
        `required`,
        `ok`,
        `on`,
        `off`,
        `true`,
        `t`,
        `false`,
        `f`,
        `yes`,
        `y`,
        `no`,
        `n`,
        `all`,
        `none`,
        `functional`,
        `granted`,
        `done`,
        `decline`,
        `declined`,
        `closed`,
        `next`,
        `mandatory`,
        `disagree`,
        `agree`,
    ];
    if (/^\$now\$$/.test(wanted)) {
        return String(Date.now());
    }
    if (/^\$currentDate\$$/.test(wanted)) {
        return new Date().toUTCString();
    }
    if (/^\$currentISODate\$$/.test(wanted)) {
        return new Date().toISOString();
    }
    const bare = wanted.replace(/^(["'])(.*)\1$/, `$2`);
    return bare === `` || bare === `{}` || bare === `[]` || /^-?\d{1,5}$/.test(bare) || words.includes(bare.toLowerCase()) ? wanted : undefined;
}

/** Takes the paths of `prune` out of `value` where it has every one of `needed`. `[]` in a path is any of a list, `[-]` the
 *  ones of a list to take out whole, `{}` any key, `*` any of either. */
export function intenticPrune(value: Any, prune?: string, needed?: string): boolean {
    const paths = (text?: string): string[][] =>
        (text ?? ``)
            .split(/ +/)
            .filter((path) => path !== ``)
            .map((path) => path.split(`.`));
    const each = (at: Any, key: string): string[] => {
        if (at === null || typeof at !== `object`) {
            return [];
        }
        if (key === `*` || (key === `[]` && Array.isArray(at)) || (key === `{}` && !Array.isArray(at))) {
            return Object.keys(at);
        }
        return Object.hasOwn(at, key) ? [key] : [];
    };
    const has = (at: Any, [key, ...rest]: string[]): boolean => key === undefined || each(at, key).some((one) => has(at[one], rest));
    const take = (at: Any, [key, ...rest]: string[]): boolean => {
        if (key === undefined || at === null || typeof at !== `object`) {
            return false;
        }
        if (key === `[-]` && Array.isArray(at)) {
            const kept = at.filter((one) => !has(one, rest));
            const changed = kept.length !== at.length;
            at.splice(0, at.length, ...kept);
            return changed;
        }
        let changed = false;
        for (const one of each(at, key)) {
            if (rest.length === 0) {
                changed = Reflect.deleteProperty(at, one) || changed;
            } else {
                changed = take(at[one], rest) || changed;
            }
        }
        return changed;
    };
    if (value === null || typeof value !== `object` || !paths(needed).every((path) => has(value, path))) {
        return false;
    }
    return paths(prune)
        .map((path) => take(value, path))
        .some(Boolean);
}

/** Keep the page's original parser in this set of scriptlets. If a JSON.parse rule already took
 * the fields out, a response rule would see no change and give the page the original text. */
export function intenticParser(): typeof JSON.parse {
    const shared: typeof intenticParser & { original?: typeof JSON.parse } = intenticParser;
    shared.original ??= JSON.parse;
    return shared.original;
}

/** Some player responses start with a line that keeps the JSON from running as a script. */
export function intenticPruneText(prune?: string, needed?: string): (text: string) => string {
    const parse = intenticParser();
    return (text) => {
        const prefix = /^\)\]\}'\r?\n/.exec(text)?.[0] ?? ``;
        const value = parse(text.slice(prefix.length));
        return intenticPrune(value, prune, needed) ? prefix + JSON.stringify(value) : text;
    };
}

/** Whether a request is one `needles` means: `url`-less words are the address, `method:POST` and the like the rest. */
export function intenticMeant(needles: string | undefined, request: Readonly<Record<string, string>>): boolean {
    const asked = (needles ?? ``).trim();
    if (asked === `` || asked === `*`) {
        return true;
    }
    const parts = /^\/.+\/[a-z]*$/s.test(asked) ? [asked] : asked.split(/\s+/);
    return parts.every((part) => {
        const named = /^([a-z]+):(.+)$/i.exec(part);
        const name = named?.[1]?.toLowerCase() ?? ``;
        const isNamed = named !== null && [`method`, `mode`, `credentials`, `cache`, `redirect`, `referrer`, `url`, `body`].includes(name);
        return intenticFinder(isNamed ? named[2] : part)(request[isNamed ? name : `url`] ?? ``);
    });
}

/** What a request that is not made is answered with: nothing, or what a list says it should look like. */
export function intenticBody(kind?: string): { readonly text: string; readonly type: string } {
    const wanted = kind ?? ``;
    const size = /^length:(\d+)(?:-(\d+))?$/.exec(wanted);
    if (size !== null) {
        const [least, most] = [Number(size[1]), Number(size[2] ?? size[1])];
        return { text: `x`.repeat(Math.min(500_000, least + Math.floor(Math.random() * (most - least + 1)))), type: `text/plain` };
    }
    if (wanted === `true`) {
        return { text: Math.random().toString(36).slice(2), type: `text/plain` };
    }
    const known: Record<string, readonly [string, string]> = {
        emptyObj: [`{}`, `application/json`],
        emptyArr: [`[]`, `application/json`],
        "noop.html": [`<!doctype html><html><head></head><body></body></html>`, `text/html`],
        "noop.js": [`(function(){})()`, `application/javascript`],
        "war:noop-vmap1.xml": [`<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"></vmap:VMAP>`, `text/xml`],
    };
    const [text, type] = known[wanted] ?? [``, `text/plain`];
    return { text, type };
}

/** `name` (a timer of the window's) left unset for what a list means by its code and its time (`500`, `!500`, `100-900`). */
export function intenticUntimed(name: string, needle?: string, time?: string): void {
    const found = intenticFinder(needle);
    const not = time?.startsWith(`!`) ?? false;
    const [least, most] = (time ?? ``)
        .replace(`!`, ``)
        .split(`-`)
        .map((part) => Number.parseInt(part, 10));
    const timed = (ms: number): boolean => {
        if (least === undefined || Number.isNaN(least)) {
            return true;
        }
        return (most === undefined || Number.isNaN(most) ? ms === least : ms >= least && ms <= most) !== not;
    };
    if ((needle ?? ``) === `` && (time ?? ``) === ``) {
        return;
    }
    intenticWrap(window, name, (run, self, args) => {
        const means = found(String(args[0])) && timed(Number(args[1] ?? 0));
        return Reflect.apply(run, self, means ? [() => {}, ...args.slice(1)] : args);
    });
}

/** `name` (a timer) run `boost` times as fast for what a list means, by its code and its time (`*` for any). */
export function intenticHurry(name: string, needle?: string, time?: string, boost?: string): void {
    const found = intenticFinder(needle);
    const wanted = time === `*` ? undefined : Number.parseInt(time ?? ``, 10) || 1000;
    const by = Math.min(50, Math.max(0.001, Number.parseFloat(boost ?? ``) || 0.05));
    intenticWrap(window, name, (run, self, args) => {
        const means = (wanted === undefined || Number(args[1]) === wanted) && found(String(args[0]));
        return Reflect.apply(run, self, means ? [args[0], Number(args[1]) * by, ...args.slice(2)] : args);
    });
}

/** Keeps the answer `value` under `key` in what the site stores, or drops it (`$remove$`). */
export function intenticStore(store: Storage, key?: string, value?: string): void {
    if (key === undefined || key === ``) {
        return;
    }
    if (value === `$remove$`) {
        const isPattern = /^\/.+\/$/.test(key);
        const means = intenticFinder(key);
        for (const one of Object.keys(store).filter((name) => (isPattern ? means(name) : name === key))) {
            store.removeItem(one);
        }
        return;
    }
    const said: Record<string, string> = { undefined: `undefined`, null: `null`, emptyArr: `[]`, emptyObj: `{}`, emptyStr: `` };
    const answer = value !== undefined && Object.hasOwn(said, value) ? said[value] : intenticAnswer(value);
    if (answer !== undefined && store.getItem(key) !== answer) {
        store.setItem(key, answer);
    }
}

/** Answers a notice in the cookie the site itself would have; whether it was not so already. */
export function intenticCookie(name?: string, value?: string, path?: string): boolean {
    const answer = intenticAnswer(value);
    if (name === undefined || name === `` || answer === undefined) {
        return false;
    }
    const key = encodeURIComponent(decodeURIComponent(name.replace(/%(?![0-9a-f]{2})/gi, `%25`)));
    const there = document.cookie.split(/;\s*/).find((one) => one.startsWith(`${key}=`) || one.startsWith(`${name}=`));
    if (there !== undefined && there.slice(there.indexOf(`=`) + 1) === answer) {
        return false;
    }
    const secure = location.protocol === `https:` || /^__(?:secure|host)-/i.test(name) ? `; Secure` : ``;
    const year = new Date(Date.now() + 365 * 86_400_000).toUTCString();
    document.cookie = `${/^[\w!#$%&'*+.^`|~-]+$/.test(name) ? name : key}=${answer}; expires=${year}${path === `none` ? `` : `; path=/`}${secure}; SameSite=Lax`;
    return true;
}
