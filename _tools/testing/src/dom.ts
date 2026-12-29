import { afterAll } from "bun:test";
import vm from "node:vm";
import { JSDOM } from "./jsdom.js";

// Every jsdom window member that is not an ECMAScript intrinsic becomes a global, over the runtime's own but for KEEP_RUNTIME.

// Fake timers, a fetched Response and compared bytes belong to the runtime's realm, so these stay the runtime's.
const KEEP_RUNTIME = new Set<string>([
    `URL`,
    `URLSearchParams`,
    `Headers`,
    `AbortController`,
    `AbortSignal`,
    `TextEncoder`,
    `TextDecoder`,
    `performance`,
    `crypto`,
    `setTimeout`,
    `setInterval`,
    `clearTimeout`,
    `clearInterval`,
    `queueMicrotask`,
    `atob`,
    `btoa`,
    `onmessage`,
    `onerror`,
]);

// Intrinsics taken from the window anyway, so a buffer jsdom hands back passes `instanceof` in the code under test.
const WINDOW_REALM = [
    `ArrayBuffer`,
    `Uint8Array`,
    `Uint8ClampedArray`,
    `Uint16Array`,
    `Uint32Array`,
    `Int8Array`,
    `Int16Array`,
    `Int32Array`,
    `Float32Array`,
    `Float64Array`,
];

// Aliases of the global itself, set by hand below rather than copied.
const SKIP_KEYS = new Set<string>([`window`, `self`, `top`, `parent`, `constructor`]);

const INTRINSICS = new Set<string>(Object.getOwnPropertyNames(vm.runInNewContext(`globalThis`)));

type Global = Record<string, unknown>;

const isClassLikeName = (name: string): boolean => name[0] === name[0]?.toUpperCase();

// Every window member, own or inherited: a new one always, one the runtime already has unless it is its own to keep.
const windowKeys = (global: Global, win: Global): Set<string> => {
    const keys = new Set<string>(WINDOW_REALM);
    for (
        let level: object | null = win;
        level !== null && level !== (win[`Object`] as ObjectConstructor).prototype;
        level = Object.getPrototypeOf(level)
    ) {
        for (const key of Object.getOwnPropertyNames(level)) {
            if (!SKIP_KEYS.has(key) && (!(key in global) || (!INTRINSICS.has(key) && !KEEP_RUNTIME.has(key)))) {
                keys.add(key);
            }
        }
    }
    return keys;
};

const populateGlobal = (global: Global, win: Global): void => {
    const overrides = new Map<string, unknown>();
    for (const key of windowKeys(global, win)) {
        const value = win[key];
        const bound = typeof value === `function` && !isClassLikeName(key) ? (value as (...args: unknown[]) => unknown).bind(win) : undefined;
        Object.defineProperty(global, key, {
            get: () => (overrides.has(key) ? overrides.get(key) : (bound ?? win[key])),
            set: (next: unknown) => {
                overrides.set(key, next);
            },
            configurable: true,
        });
    }
    global[`window`] = global;
    global[`self`] = global;
    global[`top`] = global;
    global[`parent`] = global;
    const document = global[`document`] as { defaultView?: unknown } | undefined;
    if (document?.defaultView !== undefined) {
        Object.defineProperty(document, `defaultView`, { get: () => global, enumerable: true, configurable: true });
    }
};

// A DOM error handler that throws fails the file unless the suite listens for `error` itself.
const catchWindowErrors = (win: Window): void => {
    let userErrorListeners = 0;
    win.addEventListener(`error`, (event) => {
        if (userErrorListeners === 0 && event.error != null) {
            event.preventDefault();
            queueMicrotask(() => {
                throw event.error;
            });
        }
    });
    const add = win.addEventListener.bind(win);
    const remove = win.removeEventListener.bind(win);
    win.addEventListener = ((...args: Parameters<Window[`addEventListener`]>) => {
        if (args[0] === `error`) {
            userErrorListeners += 1;
        }
        return add(...args);
    }) as Window[`addEventListener`];
    win.removeEventListener = ((...args: Parameters<Window[`removeEventListener`]>) => {
        if (args[0] === `error` && userErrorListeners > 0) {
            userErrorListeners -= 1;
        }
        return remove(...args);
    }) as Window[`removeEventListener`];
};

// jsdom's EventTarget wants its own AbortSignal; a Node signal handed to addEventListener is bridged to one.
const patchAddEventListener = (win: Global): void => {
    const controllers = new WeakMap<AbortSignal, AbortController>();
    const JsdomAbortSignal = win[`AbortSignal`] as typeof AbortSignal;
    const JsdomAbortController = win[`AbortController`] as typeof AbortController;
    const proto = (win[`EventTarget`] as typeof EventTarget).prototype;
    const original = proto.addEventListener;
    const bridged = (signal: AbortSignal): AbortSignal => {
        let controller = controllers.get(signal);
        if (controller === undefined) {
            controller = new JsdomAbortController();
            const forward = controller;
            signal.addEventListener(`abort`, () => forward.abort(signal.reason));
            controllers.set(signal, controller);
        }
        return controller.signal;
    };
    proto.addEventListener = function addEventListener(this: EventTarget, ...args: Parameters<EventTarget[`addEventListener`]>) {
        const [type, callback, options] = args;
        if (typeof options === `object` && options?.signal != null && !(options.signal instanceof JsdomAbortSignal)) {
            return original.call(this, type, callback, { ...options, signal: bridged(options.signal) });
        }
        return original.apply(this, args);
    };
};

// A failed matcher prints what it received through this hook, and a jsdom node without it prints its whole object graph,
// window and document included: one `toBeNull()` on a found element was 1.27M log lines on 2026-10-16, and relaying them
// held the run long enough to time out a test in another file. The node's markup is what the failure needs. A `toEqual`
// diff does not consult the hook, so compare markup or a boolean there rather than a node.
const MARKUP_SHOWN = 2000;
const inspectNodesAsMarkup = (win: Global): void => {
    // SAFETY: the window's own DOM classes, read by name off a jsdom window, which defines both.
    const NodeClass = win[`Node`] as typeof Node;
    // SAFETY: as above.
    const ElementClass = win[`Element`] as typeof Element;
    Object.defineProperty(NodeClass.prototype, Symbol.for(`nodejs.util.inspect.custom`), {
        value(this: Node): string {
            // The prototype itself, inspected directly, has no node behind its getters.
            if (!(this instanceof NodeClass)) {
                return `[${NodeClass.name} prototype]`;
            }
            const markup = this instanceof ElementClass ? this.outerHTML : (this.textContent ?? ``);
            const clipped =
                markup.length > MARKUP_SHOWN ? `${markup.slice(0, MARKUP_SHOWN)}… (${String(markup.length - MARKUP_SHOWN)} more characters)` : markup;
            return `${this.nodeName} ${clipped}`;
        },
        configurable: true,
    });
};

const dom = new JSDOM(`<!DOCTYPE html>`, { pretendToBeVisual: true, url: `http://localhost:3000`, runScripts: `dangerously` });
// jsdom has no text layout and omits Range's geometry API; ranges expose no line boxes here.
dom.window.Range.prototype.getClientRects ??= () => Object.assign([], { item: () => null });
const win = dom.window as unknown as Global;
const global = globalThis as unknown as Global;

// Before the runtime's signal classes replace jsdom's on the window: the bridge below keys on jsdom's own.
patchAddEventListener(win);
inspectNodesAsMarkup(win);

// jsdom lacks structuredClone and the encoders; the fetch family is always the runtime's, so a Response is its fetch's own.
for (const name of [`structuredClone`, `TextEncoder`, `TextDecoder`]) {
    if (global[name] !== undefined && win[name] === undefined) {
        win[name] = global[name];
    }
}
for (const name of [`fetch`, `Response`, `Headers`, `AbortController`, `AbortSignal`, `URLSearchParams`]) {
    if (global[name] !== undefined) {
        win[name] = global[name];
    }
}

// Nobody is reading a test's page, where jsdom says somebody always is; a suite with a reader says so itself.
dom.window.Document.prototype.hasFocus = () => false;

catchWindowErrors(dom.window as unknown as Window);
populateGlobal(global, win);

// pretendToBeVisual's frame clock keeps an unclosed window resident in the worker for every later file.
afterAll(() => {
    dom.window.close();
});

// jsdom fires `load` a task after it built the page; a suite starts on a page that has loaded. Last of all, since what a suite
// imports beside this runs during the wait, and a class of it may extend HTMLElement as it loads.
if (dom.window.document.readyState !== `complete`) {
    await new Promise((loaded) => dom.window.addEventListener(`load`, loaded, { once: true }));
}

export { dom };
