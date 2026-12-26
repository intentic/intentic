import { Await } from "@intentic/ui";
import { type Component, computed, defineComponent, h, onBeforeUnmount, onMounted } from "vue";
import { useRouter } from "vue-router";
import type { ViewLoader } from "../../components/asyncView";
import { useChunkLoaded, type ViewChunk, viewChunk } from "../../components/chunk/viewChunk";
import ChunkLoadNotice from "../../components/chunk/ChunkLoadNotice.vue";
import { pageImprint } from "../../lib/routes/pageImprint";
import { whenIdle } from "../../lib/whenIdle";
import SectionsOutline from "../../components/SectionsOutline.vue";

// A HUB SECTION'S CODE, FETCHED WHEN THE SECTION IS OPENED. A hub draws one section at a time, so bundling them all
// into the hub's chunk made a reload of any one page pay for every page. Each section is a chunk of its own instead,
// waited for the way a route's chunk is (components/viewChunk.ts, drawn by <Await>): nothing for a short wait; past the
// reveal delay, the section as it last looked (its imprint), or until it has been seen once its outline: the one it names,
// else the body of the hub's route outline (SectionsOutline.vue), standing until the section's own first reads have
// answered too; a dead chunk gets loadChunk's one reload, and any other failure a notice with a retry.
// A SECTION'S FRAME IS NEVER BEHIND ITS CODE. A section whose top is the same whatever it reads (a page's parts as tabs,
// the verbs at the strip's end) is imported by its hub as it is, and lazy-loads its parts with this instead, each naming
// the outline its own first read draws (SandboxAccess.vue, SandboxExtensions.vue). An outline drawn by hand for a whole
// section promised a shape the section did not have, and drifted from it with every change nobody saw beside it.
// Once the hub has drawn the section it opened on, it warms the rest at idle (useSectionWarmup), so moving between
// sections draws at once, as it did when they were all in one chunk.

type Loader<T> = () => Promise<{ readonly default: T }>;

// One chunk per section component, made once as its hub's module is read
const chunks = new WeakMap<object, ViewChunk<Component>>();
// The same chunks in the order they were made, for the shell's idle walk (shell/prefetch/prefetch.ts): a hub is two
// fetches, its own code and then the section it opens on, and the walk that only knew the first left every section's to
// the press (2026-12-26: Settings opened in 0.5-1.6 s with nothing asked of the sandbox at all).
const made: ViewLoader[] = [];
export const sectionLoaders = (): readonly ViewLoader[] => made;
// The waits a drawn section is in, which the warm-up lets finish before it starts its own
const arriving = new Set<Promise<void>>();

/**
 * A section of a hub whose code is fetched the first time it is drawn: a stand-in for the component `load` resolves to,
 * taking the same props, attributes and slots. `name` tells it apart from the other sections a page can draw together
 * (a settings page and its parts), since what it last looked like is remembered per path, per open part and per section.
 * `outline` is what it draws on its first wait, before it has a look of its own: the component its own first read draws
 * (never one drawn for this alone), else the generic outline.
 */
export const lazySection = <T extends Component>(name: string, load: Loader<T>, outline: Component = SectionsOutline): T => {
    const chunk = viewChunk<Component>(async () => (await load()).default);

    const wrapper: Component = defineComponent({
        name: `LazySection`,
        // Everything handed to the stand-in is the section's: it declares no props of its own.
        inheritAttrs: false,
        setup(_props, { attrs, slots }) {
            const router = useRouter();
            // Per path and open part, as a route's view is imprinted (asyncView.ts), under a name of the hub's own: the
            // route's imprint is the whole hub, rail and all. Followed, not read once: a section with parts (Activity's
            // `?section=`) stays mounted while they change, and each part is remembered as itself. A new name alone
            // never takes a drawn region back (Await), it only moves where its look is kept.
            const imprint = computed(() => `hub:${pageImprint(router.currentRoute.value)}#${name}`);
            const { loaded: section, offline } = useChunkLoaded(() => chunk);
            if (chunk.landed() === undefined) {
                // The same fetch the wait above made; settled either way, the warm-up may go on.
                const arrival = chunk.fetch();
                arriving.add(arrival);
                void Promise.allSettled([arrival]).then(() => arriving.delete(arrival));
            }
            return () =>
                h(
                    Await,
                    { of: section.value, imprint: imprint.value, page: true },
                    {
                        default: ({ data }: { readonly data: Component }) => h(data, { ...attrs }, slots),
                        fallback: () => h(outline),
                        ...(offline.value ? { failed: ({ retry }: { readonly retry: (() => void) | undefined }) => h(ChunkLoadNotice, { retry }) } : {}),
                    },
                );
        },
    });
    chunks.set(wrapper, chunk);
    made.push({ load: chunk.fetch });
    // SAFETY: the stand-in hands every prop, attribute and slot it is given to the component `load` resolves to, so it
    // takes exactly what that component takes.
    return wrapper as T;
};

const chunkOf = (section: Component | undefined): ViewChunk<Component> | undefined => (section === undefined ? undefined : chunks.get(section));

/** Whether `section` would draw now, without a wait. Reactive; a component that is not a lazy section always has. */
export const sectionLanded = (section: Component | undefined): boolean => {
    const chunk = chunkOf(section);
    return chunk === undefined || chunk.landed() !== undefined;
};

/** Fetches every one of `sections` that has not landed, together, and settles when all have, however they settled. */
export const fetchSections = async (sections: readonly (Component | undefined)[]): Promise<void> => {
    await Promise.allSettled(sections.map((section) => chunkOf(section)?.fetch()));
};

const opensOn = new Map<string, (tab: string | undefined) => Component | undefined>();

/** Says which section the hub at `page` draws for a tab of its address, none for the one it opens on: said as its module is read. */
export const hubOpensOn = (page: string, sectionOf: (tab: string | undefined) => Component | undefined): void => {
    opensOn.set(page, sectionOf);
};

/** Fetches the section the hub at `page` draws for `tab`; nothing while the hub's own code has not been read. */
export const fetchHubSection = (page: string, tab: string | undefined): Promise<void> => fetchSections([opensOn.get(page)?.(tab)]);

/**
 * Warms the chunks of `sections` one at a time, each in an idle moment, once the section the hub opened on has drawn:
 * after the first paint, moving to another section draws at once. Read afresh at every step, so the walk follows an
 * index that fills in or changes with the reader; it ends when the hub unmounts.
 */
export const useSectionWarmup = (sections: () => readonly (Component | undefined)[]): void => {
    let live = true;
    // Each chunk once per walk: one that fails is the click path's to retry, which recovers its own failures.
    const tried = new Set<ViewChunk<Component>>();
    const warm = async (chunk: ViewChunk<Component>): Promise<void> => {
        try {
            await chunk.fetch();
        } catch {
            // background work; the click path surfaces and recovers its own failures.
        }
    };
    const step = (): void => {
        whenIdle(() => {
            if (!live) {
                return;
            }
            const cold = sections()
                .map(chunkOf)
                .find((chunk) => chunk !== undefined && chunk.landed() === undefined && !tried.has(chunk));
            if (cold === undefined) {
                return;
            }
            tried.add(cold);
            void warm(cold).then(step);
        });
    };
    // Mounted is after the open section's stand-in has asked for its chunk; that one goes first, alone.
    onMounted(() => {
        void Promise.allSettled(arriving).then(step);
    });
    onBeforeUnmount(() => {
        live = false;
    });
};
