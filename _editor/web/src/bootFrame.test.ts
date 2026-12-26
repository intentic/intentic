import "@intentic/testing/dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BOOT_FRAME_ID, dismissBootFrame } from "./lib/windows/bootFrame";

// index.html has to be able to draw one frame on its own, because everything else about this app is downstream of a
// bundle that has not arrived yet. On a cold start — a new machine, an empty HTTP cache, a webview profile being
// created underneath it — the gap between "the document painted" and "Vue mounted" is the entire window, and an
// empty container for that long is what the desktop app's first launch looked like: a black rectangle.

const html = readFileSync(resolve(import.meta.dirname, `../index.html`), `utf8`);
const main = readFileSync(resolve(import.meta.dirname, `./main.ts`), `utf8`);
const root = readFileSync(resolve(import.meta.dirname, `./App.vue`), `utf8`);
const page = new DOMParser().parseFromString(html, `text/html`);

/** What main.ts hands to Vue. Read from the source, since the mount clears whatever is inside it. */
const mountSelector = (): string => {
    const selector = /\.mount\(\s*["'`]([^"'`]+)["'`]\s*\)/u.exec(main)?.[1];
    expect(selector, `main.ts mounts on nothing this test can find`).toEqual(expect.any(String));
    return selector ?? ``;
};

describe(`the boot frame`, () => {
    // Outside the mount, because the mount comes before the first route's guards and the app draws nothing while they
    // wait: inside it, `app.mount` took the frame down and left a bare canvas for as long as the platform took to answer.
    it(`stands beside the element Vue mounts on, never in it, and names what is happening`, () => {
        const frame = page.getElementById(BOOT_FRAME_ID);

        expect(frame?.classList.contains(`boot`)).toBe(true);
        expect(frame?.querySelector(`.boot-mark`)).not.toBeNull();
        expect(frame?.querySelector(`.boot-note`)?.textContent?.trim()).not.toBe(``);
        expect(page.querySelector(mountSelector())?.childElementCount).toBe(0);
        expect(frame?.closest(mountSelector())).toBeNull();
    });

    it(`is taken down by the root once the first route has drawn, landed or failed`, () => {
        document.body.innerHTML = page.body.innerHTML;
        const slow = document.querySelector(`.boot-slow`);

        dismissBootFrame();

        expect(document.getElementById(BOOT_FRAME_ID)).toBeNull();
        // What the stuck-start timer asks before it speaks.
        expect(slow?.isConnected).toBe(false);
        expect(root).toMatch(/\.then\(\(\) => \{\s*dismissBootFrame\(\);\s*firstRouteMounted\(\);/u);
    });

    // Over the mounted app until then, so it must not take a press meant for what the app puts up in that time.
    it(`lets every press through but its own Reload`, () => {
        const inline = [...page.querySelectorAll(`head style`)].map((style) => style.textContent ?? ``).join(``);
        const block = (selector: string): string => new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{([^}]*)\\}`, `u`).exec(inline)?.[1] ?? ``;

        expect(block(`\\.boot`)).toMatch(/pointer-events:\s*none;/u);
        expect(block(`#boot-reload`)).toMatch(/pointer-events:\s*auto;/u);
    });

    it(`carries its own styles, since the stylesheet it stands in for may not have arrived`, () => {
        const inline = [...page.querySelectorAll(`head style`)].map((style) => style.textContent ?? ``).join(``);

        expect(inline).toContain(`.boot`);
        expect(inline).toContain(`.boot-mark`);
    });

    // The bug this is for: body's `bg-canvas` is a class in the bundle, so until the bundle lands the document
    // wears the browser's white — a flash of daylight at every refresh for the reader who picked the dark.
    it(`paints a canvas of its own for each look, since the stylesheet naming them has not arrived`, () => {
        const inline = [...page.querySelectorAll(`head style`)].map((style) => style.textContent ?? ``).join(``);
        const painted = (selector: string): string[] => {
            const block = new RegExp(`:where\\(${selector}\\)\\s*\\{([^}]*)\\}`, `u`).exec(inline)?.[1] ?? ``;
            return [...block.matchAll(/([\w-]+):\s*([^;]+);/gu)].map(([, property, value]) => `${property}: ${value?.trim() ?? ``}`);
        };

        expect(painted(`html`)).toEqual([`background-color: #f4f1ec`, `color-scheme: light`]);
        expect(painted(`html\\[data-mode="dark"\\]`)).toEqual([`background-color: #141210`, `color-scheme: dark`]);
        expect(painted(`html\\[data-skin="sanctum"\\]`)).toEqual([`background-color: #141210`, `color-scheme: dark`]);
        expect(painted(`html\\[data-skin="sanctum-sunset"\\]`)).toEqual([`background-color: #090c15`, `color-scheme: dark`]);
        expect(painted(`html\\[data-skin="silver"\\]`)).toEqual([`background-color: #121518`, `color-scheme: dark`]);
    });

    // A start that is merely slow must never be called broken, so the second line ships hidden and arrives late; a
    // start that is stuck leaves the reader something to press. `isConnected` is the first screen's cancellation: by
    // the time the timer runs, a successful boot has already taken down the element it asks about.
    it(`holds back the stuck-start notice until a timer that the first screen cancels`, () => {
        const slow = page.querySelector(`.boot-slow`);

        expect(slow?.hasAttribute(`hidden`)).toBe(true);
        expect(slow?.querySelector(`#boot-reload`)).not.toBeNull();
    });
});
