import { type Any, intenticBody, intenticFinder, intenticMeant, intenticParser, intenticPrune, intenticPruneText, intenticWrap } from "./helpers.js";

// Answer a request that is not to be made, or take the adverts out of one that was.

export function preventFetch(needles?: string, body?: string, kind?: string): void {
    intenticWrap(window, `fetch`, (run, self, args) => {
        const [what, given] = args;
        const asked = what instanceof Request ? what : undefined;
        const url = asked?.url ?? String(what);
        const about: Record<string, string> = {
            url: URL.canParse(url, location.href) ? new URL(url, location.href).href : url,
            method: String(given?.method ?? asked?.method ?? `GET`).toUpperCase(),
        };
        for (const name of [`mode`, `credentials`, `cache`, `redirect`, `referrer`] as const) {
            about[name] = String(given?.[name] ?? asked?.[name] ?? ``);
        }
        if ((needles ?? ``) === `` || !intenticMeant(needles, about)) {
            return Reflect.apply(run, self, args);
        }
        const { text, type } = intenticBody(body);
        const answer = new Response(text, {
            status: 200,
            statusText: `OK`,
            headers: { "content-type": type, "content-length": String(text.length) },
        });
        Object.defineProperty(answer, `url`, { value: about[`url`] });
        if (kind !== undefined && /^(?:basic|cors|default|opaque)$/.test(kind)) {
            Object.defineProperty(answer, `type`, { value: kind });
        }
        return new Promise((resolve) => {
            setTimeout(() => resolve(answer), 1);
        });
    });
}

export function preventXhr(needles?: string, body?: string): void {
    const meant = new WeakMap<XMLHttpRequest, string>();
    const own = XMLHttpRequest.prototype;
    intenticWrap(own, `open`, (run, self, args) => {
        const url = String(args[1]);
        const full = URL.canParse(url, location.href) ? new URL(url, location.href).href : url;
        meant.delete(self);
        if ((needles ?? ``) !== `` && intenticMeant(needles, { url: full, method: String(args[0]).toUpperCase() })) {
            meant.set(self, full);
        }
        return Reflect.apply(run, self, args);
    });
    intenticWrap(own, `send`, (run, self, args) => {
        const url = meant.get(self);
        if (url === undefined) {
            return Reflect.apply(run, self, args);
        }
        const { text, type } = intenticBody(body);
        const kind = self.responseType;
        const made = (): Any => {
            if (kind === `json`) {
                try {
                    return JSON.parse(text);
                } catch {
                    // what an engine answers for a text that is not one.
                    return null;
                }
            }
            if (kind === `arraybuffer`) {
                return new TextEncoder().encode(text).buffer;
            }
            if (kind === `blob`) {
                return new Blob([text], { type });
            }
            return kind === `document` ? new DOMParser().parseFromString(text, `text/html`) : text;
        };
        const answer = made();
        const is = (name: string, value: Any): Any => Object.defineProperty(self, name, { configurable: true, value });
        setTimeout(() => {
            is(`readyState`, 4);
            is(`status`, 200);
            is(`statusText`, `OK`);
            is(`responseURL`, url);
            is(`response`, answer);
            if (kind === `` || kind === `text`) {
                is(`responseText`, text);
            }
            is(`getAllResponseHeaders`, () => `content-type: ${type}\r\ncontent-length: ${text.length}\r\n`);
            is(
                `getResponseHeader`,
                (name: string) => ({ "content-type": type, "content-length": String(text.length) })[String(name).toLowerCase()] ?? null,
            );
            for (const event of [`readystatechange`, `load`, `loadend`]) {
                self.dispatchEvent(
                    event === `readystatechange` ? new Event(event) : new ProgressEvent(event, { loaded: text.length, total: text.length }),
                );
            }
        }, 1);
        return undefined;
    });
}

export function jsonPrune(prune?: string, needed?: string, stack?: string): void {
    intenticParser();
    const called = intenticFinder(stack);
    const meant = (): boolean => stack === undefined || stack === `` || called(new Error(`Here`).stack ?? ``);
    intenticWrap(JSON, `parse`, (run, self, args) => {
        const value = Reflect.apply(run, self, args);
        if (meant()) {
            intenticPrune(value, prune, needed);
        }
        return value;
    });
    intenticWrap(Response.prototype, `json`, (run, self, args) =>
        (Reflect.apply(run, self, args) as Promise<Any>).then((value) => {
            if (meant()) {
                intenticPrune(value, prune, needed);
            }
            return value;
        }),
    );
}

export function jsonPruneFetch(prune?: string, needed?: string, ...more: string[]): void {
    const pruneText = intenticPruneText(prune, needed);
    const needles = more[more.indexOf(`propsToMatch`) + 1];
    intenticWrap(window, `fetch`, async (run, self, args) => {
        const answer: Response = await Reflect.apply(run, self, args);
        const url = args[0] instanceof Request ? args[0].url : String(args[0]);
        if (more.includes(`propsToMatch`) && !intenticMeant(needles, { url, method: String(args[1]?.method ?? `GET`).toUpperCase() })) {
            return answer;
        }
        try {
            const text = await answer.clone().text();
            const changed = pruneText(text);
            if (changed === text) {
                return answer;
            }
            const pruned = new Response(changed, { status: answer.status, statusText: answer.statusText, headers: answer.headers });
            for (const name of [`url`, `type`, `ok`, `redirected`] as const) {
                Object.defineProperty(pruned, name, { value: answer[name] });
            }
            return pruned;
        } catch {
            // not JSON: as its site sent it.
            return answer;
        }
    });
}

export function jsonPruneXhr(prune?: string, needed?: string, ...more: string[]): void {
    const pruneText = intenticPruneText(prune, needed);
    const needles = more[more.indexOf(`propsToMatch`) + 1];
    const meant = new WeakSet<XMLHttpRequest>();
    const own = XMLHttpRequest.prototype;
    intenticWrap(own, `open`, (run, self, args) => {
        meant.delete(self);
        if (!more.includes(`propsToMatch`) || intenticMeant(needles, { url: String(args[1]), method: String(args[0]).toUpperCase() })) {
            meant.add(self);
        }
        return Reflect.apply(run, self, args);
    });
    for (const name of [`response`, `responseText`] as const) {
        const read = Object.getOwnPropertyDescriptor(own, name)?.get;
        if (read === undefined) {
            continue;
        }
        Object.defineProperty(own, name, {
            configurable: true,
            enumerable: true,
            get(this: XMLHttpRequest) {
                const value = read.call(this);
                if (!meant.has(this) || this.readyState !== 4) {
                    return value;
                }
                try {
                    if (this.responseType === `` || this.responseType === `text`) {
                        return pruneText(value);
                    }
                    if (this.responseType === `json`) {
                        intenticPrune(value, prune, needed);
                    }
                    return value;
                } catch {
                    // not JSON: as its site sent it.
                    return value;
                }
            },
        });
    }
}
