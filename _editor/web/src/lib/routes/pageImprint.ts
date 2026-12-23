import type { LocationQuery } from "vue-router";

// The query keys that pick which part of a page is open, each a page of its own to look at: Agent's, Activity's and
// Access's parts, the two sides of Extensions, Usage and Devices, the steps of Data protection.
const PARTS = [`section`, `view`, `step`] as const;

/**
 * The name a page's look is remembered under: its path, and the part it has open when it has parts. Each part is a
 * different page to look at, so remembering them under the path alone drew a cold load of `?section=instructions` as
 * whichever part was seen last, and until 2026-12-23 the same of Extensions' installed list, drawn as its catalogue.
 * Nothing else in the query is part of the name: an address like `?provider=` or `?file=` picks what a page shows, not
 * how it is laid out.
 */
export const pageImprint = (route: { readonly path: string; readonly query: LocationQuery }): string => {
    const open = PARTS.flatMap((key) => {
        const part = route.query[key];
        // One part at a time: an empty or repeated key names none, as the pages with parts read it.
        return typeof part === `string` && part !== `` ? [`${key}=${part}`] : [];
    });
    return open.length === 0 ? route.path : `${route.path}?${open.join(`&`)}`;
};
