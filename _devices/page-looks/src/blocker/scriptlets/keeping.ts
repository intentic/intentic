import { intenticCookie, intenticFinder, intenticStore } from "./helpers.js";

// Answer a notice where the site itself would keep the answer, or drop what it keeps.

export function setLocalStorageItem(key?: string, value?: string): void {
    intenticStore(localStorage, key, value);
}

export function setSessionStorageItem(key?: string, value?: string): void {
    intenticStore(sessionStorage, key, value);
}

export function setCookie(name?: string, value?: string, path?: string): void {
    intenticCookie(name, value, path);
}

export function setCookieReload(name?: string, value?: string, path?: string): void {
    // Once, and only where it stuck: a page that will not keep it would load for ever.
    if (intenticCookie(name, value, path) && name !== undefined && document.cookie.includes(name)) {
        location.reload();
    }
}

export function removeCookie(needle?: string): void {
    const found = intenticFinder(needle);
    const remove = (): void => {
        for (const cookie of document.cookie.split(/;\s*/)) {
            const name = cookie.split(`=`)[0] ?? ``;
            if (name === `` || !found(name)) {
                continue;
            }
            const gone = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
            const parts = location.hostname.split(`.`);
            document.cookie = gone;
            document.cookie = `${gone}; path=/`;
            for (let from = 0; from < parts.length - 1; from += 1) {
                document.cookie = `${gone}; path=/; domain=.${parts.slice(from).join(`.`)}`;
            }
        }
    };
    remove();
    addEventListener(`beforeunload`, remove);
}
