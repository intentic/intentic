import { type Any, intenticFinder, intenticHurry, intenticUntimed, intenticWrap } from "./helpers.js";

// Leave out what a page asks of its window: a listener, a timer, a window, a question, a script made of text.

export function preventAddEventListener(type?: string, needle?: string): void {
    const ofType = intenticFinder(type);
    const found = intenticFinder(needle);
    const textOf = (heard: Any): string => {
        try {
            return String(typeof heard === `function` ? heard : (heard?.handleEvent ?? ``));
        } catch {
            // allow(silent-catch): a listener that cannot be read is none the list means.
            return ``;
        }
    };
    intenticWrap(EventTarget.prototype, `addEventListener`, (run, self, args) =>
        ofType(String(args[0])) && found(textOf(args[1])) ? undefined : Reflect.apply(run, self, args),
    );
}

export function preventSetTimeout(needle?: string, time?: string): void {
    intenticUntimed(`setTimeout`, needle, time);
}

export function preventSetInterval(needle?: string, time?: string): void {
    intenticUntimed(`setInterval`, needle, time);
}

export function preventRequestAnimationFrame(needle?: string): void {
    const found = intenticFinder(needle);
    intenticWrap(window, `requestAnimationFrame`, (run, self, args) => Reflect.apply(run, self, found(String(args[0])) ? [() => {}] : args));
}

export function hurrySetTimeout(needle?: string, time?: string, boost?: string): void {
    intenticHurry(`setTimeout`, needle, time, boost);
}

export function hurrySetInterval(needle?: string, time?: string, boost?: string): void {
    intenticHurry(`setInterval`, needle, time, boost);
}

export function preventWindowOpen(needle?: string, delay?: string, decoy?: string): void {
    // The oldest lists write a `1` or `0` first: open what does not match.
    const [wanted, turned] = needle === `0` || needle === `1` ? [delay, needle === `0`] : [needle, false];
    const found = intenticFinder(wanted);
    const patience = Number.parseInt((needle === wanted ? delay : undefined) ?? ``, 10);
    intenticWrap(window, `open`, (run, self, args) => {
        if (found(args.map(String).join(` `)) === turned) {
            return Reflect.apply(run, self, args);
        }
        if (!(patience >= 0)) {
            return null;
        }
        // A page that looks at the window it opened finds one: a frame nobody sees, gone in a moment.
        const frame = document.createElement(decoy === `obj` ? `object` : `iframe`) as HTMLIFrameElement;
        frame.style.cssText = `position:absolute;height:1px;width:1px;top:-1px;opacity:0;z-index:-1;visibility:hidden`;
        document.body?.append(frame);
        setTimeout(() => frame.remove(), patience * 1000 || 1);
        const inside = frame.contentWindow;
        return inside === null
            ? null
            : new Proxy(inside, {
                  get: (of, name) => (name === `closed` ? false : typeof (of as Any)[name] === `function` ? () => {} : (of as Any)[name]),
                  set: () => true,
              });
    });
}

export function noEval(): void {
    intenticWrap(window, `eval`, () => undefined);
}

export function noEvalIf(needle?: string): void {
    const found = intenticFinder(needle);
    intenticWrap(window, `eval`, (run, self, args) => (found(String(args[0])) ? undefined : Reflect.apply(run, self, args)));
}

export function noAlertIf(needle?: string): void {
    const found = intenticFinder(needle);
    intenticWrap(window, `alert`, (run, self, args) => (found(String(args[0])) ? undefined : Reflect.apply(run, self, args)));
}

export function closeWindow(needle?: string): void {
    if (intenticFinder(needle)(location.pathname + location.search)) {
        window.close();
    }
}
