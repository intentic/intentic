import { intenticFinder, intenticMeet, intenticStop, intenticValue } from "./helpers.js";

// Stop the script that reads, writes or carries what a list names, or have it find another value there.

export function abortOnPropertyRead(path?: string): void {
    if (path === undefined || path === ``) {
        return;
    }
    const stop = intenticStop();
    intenticMeet(path, (owner, name) => {
        const was = Object.getOwnPropertyDescriptor(owner, name);
        if (was?.configurable !== false) {
            Object.defineProperty(owner, name, { configurable: false, get: stop, set: () => {} });
        }
    });
}

export function abortOnPropertyWrite(path?: string): void {
    if (path === undefined || path === ``) {
        return;
    }
    const stop = intenticStop();
    intenticMeet(path, (owner, name) => {
        const was = Object.getOwnPropertyDescriptor(owner, name);
        if (was?.configurable === false) {
            return;
        }
        const value = owner[name];
        Reflect.deleteProperty(owner, name);
        Object.defineProperty(owner, name, { configurable: false, get: () => value, set: stop });
    });
}

export function abortOnStackTrace(path?: string, needle?: string): void {
    if (path === undefined || path === ``) {
        return;
    }
    const stop = intenticStop();
    const found = intenticFinder(needle);
    // A script written into the page has the page's own address on its lines: `inlineScript`, to a list.
    const here = (location.href.split(`#`)[0] ?? ``).split(`?`)[0] ?? ``;
    const called = (): boolean => {
        const lines = (new Error(`Here`).stack ?? ``)
            .split(`\n`)
            .slice(3)
            .map((line) => line.trim().replace(/^at /, ``));
        return found(lines.map((line) => (here !== `` && line.includes(here) ? line.replace(here, `inlineScript`) : line)).join(`\n`));
    };
    intenticMeet(path, (owner, name) => {
        const was = Object.getOwnPropertyDescriptor(owner, name);
        if (was?.configurable === false) {
            return;
        }
        let value = owner[name];
        Object.defineProperty(owner, name, {
            configurable: true,
            get: () => (called() ? stop() : (was?.get?.call(owner) ?? value)),
            set: (next) => {
                if (called()) {
                    stop();
                }
                value = next;
                was?.set?.call(owner, next);
            },
        });
    });
}

export function abortCurrentScript(path?: string, needle?: string, context?: string): void {
    if (path === undefined || path === ``) {
        return;
    }
    const stop = intenticStop();
    const found = intenticFinder(needle);
    const from = intenticFinder(context);
    const own = document.currentScript;
    const textOf = (script: HTMLScriptElement): string => {
        const text = script.textContent ?? ``;
        if (text.trim() !== `` || !script.src.startsWith(`data:`)) {
            return text;
        }
        try {
            const body = script.src.slice(script.src.indexOf(`,`) + 1);
            return /^data:[^,]*;base64/.test(script.src) ? atob(body) : decodeURIComponent(body);
        } catch {
            // allow(silent-catch): an address that is not what it says it is has no text.
            return ``;
        }
    };
    const judge = (): void => {
        const script = document.currentScript;
        if (script instanceof HTMLScriptElement && script !== own && from(script.src) && found(textOf(script))) {
            stop();
        }
    };
    intenticMeet(path, (owner, name) => {
        const was = Object.getOwnPropertyDescriptor(owner, name);
        if (was?.configurable === false) {
            return;
        }
        let value = owner[name];
        Object.defineProperty(owner, name, {
            configurable: true,
            enumerable: was?.enumerable ?? true,
            get: () => {
                judge();
                return was?.get === undefined ? value : was.get.call(owner);
            },
            set: (next) => {
                judge();
                if (was?.set === undefined) {
                    value = next;
                } else {
                    was.set.call(owner, next);
                }
            },
        });
    });
}

export function setConstant(path?: string, name?: string): void {
    const value = intenticValue(name);
    if (path === undefined || path === `` || value === undefined) {
        return;
    }
    intenticMeet(path, (owner, at) => {
        const was = Object.getOwnPropertyDescriptor(owner, at);
        // A value of another kind than the page's own would break it where it is only to be told something else.
        const there = was?.get === undefined ? was?.value : undefined;
        if (there !== undefined && there !== null && value.is !== undefined && value.is !== null && typeof there !== typeof value.is) {
            return;
        }
        if (was?.configurable === false) {
            if (was.writable === true) {
                owner[at] = value.is;
            }
            return;
        }
        Object.defineProperty(owner, at, { configurable: false, enumerable: was?.enumerable ?? true, get: () => value.is, set: () => {} });
    });
}
