// The OS's colour scheme, set before the stylesheet paints: index.html may run no inline script, so this is a file of
// its own under /assets. `light` is spelled by the attribute being absent. main.ts follows later changes.
try {
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
        document.documentElement.setAttribute("data-mode", "dark");
    }
} catch {
    // allow(silent-catch): a browser without matchMedia reads the page in light, which is what no attribute means.
}
