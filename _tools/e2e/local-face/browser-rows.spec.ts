import { expect, test } from "@playwright/test";
import { serveFace } from "./local-stack.js";

// The native views start at whole logical pixels (browser-engine/window/src/windows.rs, placed). At 2×, a bar
// ending at 83.6 CSS px painted 167 physical rows while the page started at 168, exposing the window between them.
test.use({ deviceScaleFactor: 2 });

test(`the browser's rows end on the same pixel boundaries as the native pages below them`, async ({ page }) => {
    const bundle = await serveFace();
    try {
        // Give the built browser one open tab with Find visible through the desktop app's bridge.
        await page.addInitScript(() => {
            const view = { label: `browser-1` };
            const tab = { id: 1, url: `https://example.org/`, loading: false, back: false, forward: false, find: { open: true, text: ``, at: 0 } };
            const replies = new Map<string, unknown>([
                [`browser_state`, { tabs: [tab], active: 1, laid: [1], closed: [] }],
                [`browser_agents`, { paused: false, sites: {}, sandboxes: [], asks: [], scripts: [], activity: [] }],
                [`browser_playing`, []],
                [`browser_icons`, {}],
            ]);
            Object.assign(window, {
                __INTENTIC_HEARD__: () => undefined,
                __TAURI_INTERNALS__: {
                    metadata: { currentWindow: view, currentWebview: view },
                    transformCallback: () => 1,
                    invoke: async (command: string) => replies.get(command) ?? null,
                },
            });
        });
        await page.goto(`${bundle.origin}/files/browser`);
        const find = page.locator(`[data-pane] [data-find-bar]`);
        await expect(find).toBeVisible();
        for (const size of [`compact`, `large`]) {
            const edges = await find.evaluate((field, textSize) => {
                document.documentElement.setAttribute(`data-text-size`, textSize);
                const strip = document.querySelector(`[data-window-bar]`);
                const pane = field.closest(`[data-pane]`);
                if (strip === null || pane === null || field.parentElement === null) {
                    throw new Error(`The browser rows are missing`);
                }
                return {
                    tabs: strip.getBoundingClientRect().bottom,
                    address: pane.getBoundingClientRect().top,
                    find: field.parentElement.getBoundingClientRect().bottom,
                };
            }, size);
            for (const [row, y] of Object.entries(edges)) {
                expect(y, `${size} ${row}`).toBe(Math.round(y));
            }
        }
    } finally {
        await bundle.close();
    }
});
