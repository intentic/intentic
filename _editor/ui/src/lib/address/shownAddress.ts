// THE ADDRESS A PERSON IS SHOWN for one of their sandbox's own (2026-12-24): its owner may have given it a domain, and an
// address that is read, copied or opened in a tab then reads under it. The app says how, once at boot; what the app itself
// requests or frames stays the address it was given.
let shownAs = (url: string): string => url;

export const provideShownAddress = (map: (url: string) => string): void => {
    shownAs = map;
};

export const shownAddress = (url: string): string => shownAs(url);
