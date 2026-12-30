// The OS's colour scheme, followed while the page is open (public/assets/scheme.js set it before first paint). The
// page holds no preference of its own, so a reader who switches their phone to dark sees the page switch with it. Dark is
// Sunset, the look the app opens in (web/src/skins/sunset.css).
export const followColourScheme = (): void => {
    const query = globalThis.matchMedia?.(`(prefers-color-scheme: dark)`);
    if (query === undefined) {
        return;
    }
    const apply = (): void => {
        if (query.matches) {
            document.documentElement.setAttribute(`data-mode`, `dark`);
            document.documentElement.setAttribute(`data-skin`, `sanctum-sunset`);
        } else {
            document.documentElement.removeAttribute(`data-mode`);
            document.documentElement.removeAttribute(`data-skin`);
        }
    };
    apply();
    query.addEventListener(`change`, apply);
};
