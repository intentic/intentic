/* A WINDOW OF ONE TAB'S OR ONE SANDBOX'S OWN, STOOD IN FOR ON A DEV SERVER (src-tauri/src/browser/own_window.rs): a box over
   the page, with its bar and the page in it, which the strip's drag moves, hides and lets go of as the app does a window. */

export interface DevWindow {
    readonly at: (x: number, y: number) => void;
    readonly show: (shown: boolean) => void;
    readonly close: () => void;
}

const AT = { x: 160, y: 120 } as const;

/** One titled `title` with `html` in it; `pressed` when it is brought forward by a press on it. */
export const devWindow = (title: string, html: string, pressed: () => void): DevWindow => {
    const box = document.createElement(`div`);
    box.style.cssText = `position:fixed;left:0;top:0;width:640px;height:400px;z-index:2147483647;display:flex;flex-direction:column;overflow:hidden;border-radius:8px;box-shadow:0 0 0 1px rgb(0 0 0/.25),0 24px 64px rgb(0 0 0/.35);background:var(--color-card)`;
    const bar = document.createElement(`div`);
    bar.textContent = title;
    bar.style.cssText = `height:40px;line-height:40px;padding:0 12px;font:500 12px/40px system-ui;color:var(--color-content)`;
    const page = document.createElement(`iframe`);
    page.srcdoc = html;
    page.style.cssText = `flex:1;border:0;background:white`;
    box.append(bar, page);
    bar.addEventListener(`pointerdown`, pressed);
    document.documentElement.append(box);
    const at = (x: number, y: number): void => {
        box.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`;
    };
    at(AT.x, AT.y);
    return {
        at,
        // Unseen it takes no part in the pointer's way either, as a hidden window does not.
        show: (shown) => (box.style.display = shown ? `flex` : `none`),
        close: () => box.remove(),
    };
};
