import { type Component, computed, type ComputedRef, inject, type InjectionKey, provide } from "vue";

/* THE AREA A PAGE STANDS IN (2026-12-20). Some places on the rail are an area of several pages: the Inbox is its own list
   and every source's board (Issues & PRs, Pipelines, Product health), and only the Inbox has a tile. Until now each of
   those pages docked its own index beside the shell's rail, so the column there meant a filter on one page, a repository
   on the next and nothing on the third, and the area's other pages were glyphs in the page's top-right corner, where
   every other page keeps its actions. An area's host publishes its places here; <SplitView> docks THEM in the column, the
   same on every page of the area with the open one picked, and draws the page's own name over its body. A page's own
   index (`#rail`) folds above its body, as it does in a narrow pane: one column of navigation beside the rail, never two.
   Crosses as components, since the kit cannot import the router the places link through. */

export interface SplitArea {
    /** The area's name, at the head of the docked column ("Inbox"). */
    readonly title: string;
    /** The area's places, drawn in the docked column. */
    readonly index: Component;
    /** The same places folded to the open one on a single control, for a pane too narrow to dock the column. */
    readonly compact: Component;
}

const SPLIT_AREA: InjectionKey<ComputedRef<SplitArea | undefined>> = Symbol(`ui.split.area`);

/** Published by whoever hosts an area's pages, around them: every <SplitView> below docks the area's places. */
export const provideSplitArea = (area: ComputedRef<SplitArea | undefined>): void => provide(SPLIT_AREA, area);

/** Undefined for a page that is an area of its own, which is every page no host published one around. */
export function useSplitArea(): ComputedRef<SplitArea | undefined> {
    return inject(
        SPLIT_AREA,
        computed(() => undefined),
    );
}
