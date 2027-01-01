// The OS's colour scheme, followed while the page is open (public/assets/scheme.js set it before first paint). The
// page holds no preference of its own, so a reader who switches their phone to dark sees the page switch with it. Dark is
// Sunset, the look the app opens in (web/src/skins/sunset.css).
//
// The kit keeps a scheme too (ui/src/composables/useTheme.ts), dark until somebody chooses, and puts it on as it loads,
// which a page drawn with the chat's components does: every shared conversation was dark to a reader whose system is light
// (2027-01-01). So it is handed this page's, by the key it reads for that before anything else, and told of each change.
export const followColourScheme = (): void => {
    const query = globalThis.matchMedia?.(`(prefers-color-scheme: dark)`);
    if (query === undefined) {
        return;
    }
    const wear = (): `dark` | `light` => {
        const scheme = query.matches ? `dark` : `light`;
        Reflect.set(globalThis, `__INTENTIC_MODE__`, scheme);
        if (query.matches) {
            document.documentElement.setAttribute(`data-mode`, `dark`);
            document.documentElement.setAttribute(`data-skin`, `sanctum-sunset`);
        } else {
            document.documentElement.removeAttribute(`data-mode`);
            document.documentElement.removeAttribute(`data-skin`);
        }
        return scheme;
    };
    wear();
    query.addEventListener(`change`, () => {
        const scheme = wear();
        void import(`@intentic/ui/theme`).then(({ useTheme }) => useTheme().hand(scheme));
    });
};
