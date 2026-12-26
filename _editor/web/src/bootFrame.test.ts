import "@intentic/testing/dom";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BOOT_FRAME_ID, dismissBootFrame } from "./lib/windows/bootFrame";

// The one frame index.html draws on its own, for as long as the bundle takes to arrive: without it a cold start is an
// empty rectangle.

const html = readFileSync(resolve(import.meta.dirname, `../index.html`), `utf8`);
const page = new DOMParser().parseFromString(html, `text/html`);

// Outside the mount, because the mount comes before the first route's guards and the app draws nothing while they wait:
// inside it, `app.mount` took the frame down and left a bare canvas for as long as the platform took to answer.
it(`stands beside the element Vue mounts on, its stuck-start notice held back until the first screen cancels it`, () => {
    expect(page.getElementById(`app`)?.childElementCount).toBe(0);
    expect(page.querySelector(`#${BOOT_FRAME_ID} .boot-slow`)?.hasAttribute(`hidden`)).toBe(true);
    document.body.innerHTML = page.body.innerHTML;
    // What the stuck-start timer asks before it speaks.
    const slow = document.querySelector(`#${BOOT_FRAME_ID} .boot-slow`);
    dismissBootFrame();
    expect([document.getElementById(BOOT_FRAME_ID), slow?.isConnected]).toEqual([null, false]);
});

// Over the mounted app until then, so it must not take a press meant for what the app puts up in that time.
it(`lets every press through but its own Reload`, () => {
    const styles = [...page.querySelectorAll(`head style`)].map((style) => style.textContent ?? ``).join(``);
    const pressesOf = (selector: string): string | undefined =>
        new RegExp(`(?:^|\\})\\s*${selector}\\s*\\{[^}]*pointer-events:\\s*(\\w+);`, `u`).exec(styles)?.[1];
    expect([pressesOf(`\\.boot`), pressesOf(`#boot-reload`)]).toEqual([`none`, `auto`]);
});
