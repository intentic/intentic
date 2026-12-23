import { type Component, inject, type InjectionKey, onBeforeUnmount, provide, type ShallowRef, shallowRef } from "vue";

// THE PAGE'S OWN CONTROLS BESIDE ITS TITLE (2026-12-19). A hub section draws no title of its own: the hub's layout does
// (HubLayout.vue, SplitView's head row on a desktop, the page title on a phone), so a control that belongs to the whole
// page (its Simple | Advanced switch, parts/sandbox/pageDetail.ts) is handed up to be drawn there, in the corner every
// view keeps its controls in. The section registers the component while it is mounted; the layout draws whichever one
// the section on screen registered, and nothing when it registered none: the row they stand in is the page's and stays
// (SplitView.vue), so no section reserves room for controls it lacks. A section drawn outside a hub (a test, the
// design kit) registers into nothing and draws its own.

const HEAD: InjectionKey<ShallowRef<Component | undefined>> = Symbol(`hubHead`);

/** The layout's half: the slot a section's head controls land in, read to draw them. */
export const provideHubHead = (): ShallowRef<Component | undefined> => {
    const head = shallowRef<Component | undefined>(undefined);
    provide(HEAD, head);
    return head;
};

/**
 * The section's half: puts `controls` at the head of the page while the calling component is mounted. Answers whether a
 * hub draws them; false means nobody does, and the caller draws them itself.
 */
export const useHubHead = (controls: Component): boolean => {
    const head = inject(HEAD, undefined);
    if (head === undefined) {
        return false;
    }
    head.value = controls;
    onBeforeUnmount(() => {
        // Only its own: the next section may have registered before this one let go.
        if (head.value === controls) {
            head.value = undefined;
        }
    });
    return true;
};
