// WHERE SOMETHING IS IN A PAGE, in words that find it again once the page has been made anew: by its id where it has one of
// its own, or else by its place under the nearest thing that does.

const named = (id: string): string => `[id="${id.replace(/["\\]/g, `\\$&`)}"]`;

/** Where `element` is; nothing for one that no words of the page's own document reach (it is in a shadow tree). */
export const placeOf = (element: Element): string | undefined => {
    const page = element.ownerDocument;
    const steps: string[] = [];
    for (let at: Element | null = element; at !== null; at = at.parentElement) {
        if (at.id !== `` && page.querySelectorAll(named(at.id)).length === 1) {
            return [named(at.id), ...steps].join(` > `);
        }
        if (at === page.documentElement) {
            return [`:root`, ...steps].join(` > `);
        }
        const { localName } = at;
        const before = [...(at.parentElement?.children ?? [])].filter((other) => other.localName === localName).indexOf(at);
        steps.unshift(`${localName.replace(/[^\w-]/g, `\\$&`)}:nth-of-type(${before + 1})`);
    }
    return undefined;
};

export const foundAt = (place: string): Element | undefined => {
    try {
        return document.querySelector(place) ?? undefined;
    } catch {
        // allow(silent-catch): words a page of another make has no use for find nothing in it.
        return undefined;
    }
};
