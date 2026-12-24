import { afterResize } from "@intentic/ui";
import type * as Monaco from "monaco-editor-core";

// AN EDITOR FOLLOWS ITS HOST'S SIZE, EXCEPT WHILE A RESIZE HANDLE IS DRAGGED. In place of Monaco's `automaticLayout`,
// which lays the editor out inside its resize observer's callback on every frame the host changes size. Both viewers
// wrap long lines (`wordWrap: bounded`), so each such layout re-wraps every line of the file: measured on a 3,000-line
// file, 22ms a width against 2.8ms unwrapped, a whole frame on every frame of a drag of the chat's edge beside it.
// Here the editor is laid out as Monaco would lay it out (in the callback, to the size the observer reports, so a
// window resize draws no frame at the old size), unless a resize handle is being dragged: then it keeps its size
// (clipped, or with room beside it) until the pointer rests or lets go, and is laid out once at the size it rests at.

/** What follows a host: a code editor or a diff editor, both laid out to a given size. */
export interface LaidOut {
    readonly layout: (dimension?: Monaco.editor.IDimension) => void;
}

const sized = (node: Element): boolean => node.clientWidth > 0 && node.clientHeight > 0;

/**
 * The size `host` has, or while something covers it the size it will have: its nearest ancestor that is laid out. A region
 * still showing its placeholder mounts what it is waiting for out of sight (`<Await>`, `display: none`), where an editor
 * measuring its host finds nothing, wraps every line at a character or so, and has no true height for any of them.
 */
export const roomFor = (host: Element): Monaco.editor.IDimension | undefined => {
    for (let node: Element | null = host; node !== null; node = node.parentElement) {
        if (sized(node)) {
            return { width: node.clientWidth, height: node.clientHeight };
        }
    }
    return undefined;
};

/** Runs `run` once `host` is on screen: now, or when what covers it goes. Returns what stops waiting. */
export const onceShown = (host: Element, run: () => void): (() => void) => {
    if (sized(host) || !(`ResizeObserver` in globalThis)) {
        run();
        return () => {};
    }
    const observer = new ResizeObserver(() => {
        if (sized(host)) {
            observer.disconnect();
            run();
        }
    });
    observer.observe(host);
    return () => observer.disconnect();
};

/** Lays `editor` out to `host`'s content box whenever it changes; returns what stops following (before disposing it). */
export const followHostSize = (host: HTMLElement, editor: LaidOut): (() => void) => {
    // A component-test DOM has none: the editor keeps the size it was created at.
    if (!(`ResizeObserver` in globalThis)) {
        return () => {};
    }
    // Made out of sight, it takes the size it is about to be shown at, and keeps the last one whenever it is hidden.
    if (!sized(host)) {
        editor.layout(roomFor(host));
    }
    let size: Monaco.editor.IDimension | undefined;
    const lay = (): void => editor.layout(size);
    let waiting = (): void => {};
    const observer = new ResizeObserver(([entry]) => {
        if (entry === undefined || entry.contentRect.width === 0 || entry.contentRect.height === 0) {
            return;
        }
        size = { width: entry.contentRect.width, height: entry.contentRect.height };
        waiting = afterResize(lay);
    });
    observer.observe(host);
    return () => {
        observer.disconnect();
        waiting();
    };
};
