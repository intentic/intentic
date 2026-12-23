import { intenticAnswer, intenticFinder, intenticKeep, intenticWhen } from "./helpers.js";

// Change what is written in the page: where a link goes, a script's text before it runs, an element's attributes.

export function hrefSanitizer(selector?: string, source?: string): void {
    if (selector === undefined || selector === ``) {
        return;
    }
    const steps = (source === undefined || source === `` ? `text` : source).split(/\s+/);
    const decoded = (text: string): string | undefined => {
        try {
            return atob(text);
        } catch {
            // allow(silent-catch): not what the list took it for: the link stays as it is.
            return undefined;
        }
    };
    const stepped = (link: Element, text: string, step: string): string | undefined => {
        if (/^\[.+\]$/.test(step)) {
            return link.getAttribute(step.slice(1, -1)) ?? ``;
        }
        if (step.startsWith(`?`)) {
            return URL.canParse(text, location.href) ? (new URL(text, location.href).searchParams.get(step.slice(1)) ?? ``) : ``;
        }
        return step === `-base64` ? decoded(text) : text;
    };
    const addressIn = (text: string): string => {
        const plain = text.trim().replace(/[^\x21-\x7E]+$/, ``);
        const url = /^https?:/.test(plain) ? plain : plain.startsWith(`//`) ? location.protocol + plain : ``;
        return URL.canParse(url) ? new URL(url).href : ``;
    };
    const read = (link: Element): string => {
        let text: string | undefined = steps[0] === `text` ? (link.textContent ?? ``) : (link.getAttribute(`href`) ?? ``);
        for (const step of steps) {
            text = text === undefined ? undefined : stepped(link, text, step);
        }
        return addressIn(text ?? ``);
    };
    intenticKeep(() => {
        for (const link of document.querySelectorAll(selector)) {
            const to = read(link);
            if (to !== `` && link.hasAttribute(`href`) && link.getAttribute(`href`) !== to) {
                link.setAttribute(`href`, to);
            }
        }
    });
}

export function removeNodeText(name?: string, needle?: string): void {
    const kind = (name ?? ``).toLowerCase();
    const found = intenticFinder(needle);
    if (kind === ``) {
        return;
    }
    const own = document.currentScript;
    const look = (node: Node): void => {
        const text = node.textContent ?? ``;
        if (node !== own && node.nodeName.toLowerCase() === kind && text !== `` && found(text)) {
            node.textContent = ``;
        }
    };
    const watcher = new MutationObserver((changes) => {
        for (const change of changes) {
            change.addedNodes.forEach((node) => look(node));
            if (change.type === `childList` && change.target !== document) {
                look(change.target);
            }
        }
    });
    // From the page's first tag: a script's text is there, and not run, in the moment it is added.
    watcher.observe(document, { childList: true, subtree: true });
    for (const node of kind === `#text` ? [] : document.querySelectorAll(kind)) {
        look(node);
    }
    intenticWhen(`complete`, () => setTimeout(() => watcher.disconnect(), 3000));
}

export function removeAttribute(names?: string, selector?: string, how?: string, ...more: string[]): void {
    const wanted = (names ?? ``).split(/\s*\|\s*/).filter((name) => name !== ``);
    if (wanted.length === 0) {
        return;
    }
    const all = selector === undefined || selector === `` ? wanted.map((name) => `[${CSS.escape(name)}]`).join(`,`) : selector;
    const remove = (): void => {
        for (const one of document.querySelectorAll(all)) {
            for (const name of wanted) {
                one.removeAttribute(name);
            }
        }
    };
    const quit = more[more.indexOf(`quitAfter`) + 1];
    if (/\bcomplete\b/.test(how ?? ``)) {
        intenticWhen(`complete`, remove);
    } else if (/\bstay\b/.test(how ?? ``) || more.includes(`quitAfter`)) {
        intenticKeep(remove, more.includes(`quitAfter`) ? quit : undefined);
    } else {
        if (/\basap\b/.test(how ?? ``)) {
            remove();
        }
        intenticWhen(`interactive`, remove);
        intenticWhen(`complete`, remove);
    }
}

export function removeClass(names?: string, selector?: string, how?: string): void {
    const wanted = (names ?? ``).split(/\s*\|\s*/).filter((name) => name !== ``);
    if (wanted.length === 0) {
        return;
    }
    const all = selector === undefined || selector === `` ? wanted.map((name) => `.${CSS.escape(name)}`).join(`,`) : selector;
    const remove = (): void => {
        for (const one of document.querySelectorAll(all)) {
            one.classList.remove(...wanted);
        }
    };
    if (/\bstay\b/.test(how ?? ``)) {
        intenticKeep(remove);
    } else {
        intenticWhen(`interactive`, remove);
        intenticWhen(`complete`, remove);
    }
}

export function setAttribute(selector?: string, name?: string, value?: string): void {
    const given = (value ?? ``).trim();
    // An address or a script is nothing for a list to write: words, small numbers, and what is on the element already.
    const copied = /^\[(.+)\]$/.exec(given)?.[1];
    if (
        selector === undefined ||
        name === undefined ||
        /^on|^src|^href|^style$/i.test(name) ||
        (copied === undefined && intenticAnswer(given) === undefined)
    ) {
        return;
    }
    intenticKeep(() => {
        for (const one of document.querySelectorAll(selector)) {
            const next = copied === undefined ? given : (one.getAttribute(copied) ?? ``);
            if (one.getAttribute(name) !== next) {
                one.setAttribute(name, next);
            }
        }
    });
}
