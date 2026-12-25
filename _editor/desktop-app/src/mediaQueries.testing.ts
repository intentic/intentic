import "@intentic/testing/dom";

/** The kit's device readout asks media queries at import, which jsdom has none of: call this before loading the module under test. */
export const stubMediaQueries = (): void => {
    globalThis.matchMedia ??= ((query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
    })) as unknown as typeof globalThis.matchMedia;
};
