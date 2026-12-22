import type { Component } from "vue";
import ArticleBody from "./ArticleBody.vue";
import type { Presented } from "./envelope";
import PostBody from "./PostBody.vue";
import WorkBody from "./WorkBody.vue";

/* WHICH BODY A CARD DRAWS, by what its envelope is: the pattern of Atlas's envelope view variants (a match and a
   component, the first match wins, the last matches everything). A new schema.org type is a new entry here; the card's
   shell, its proof and its presses stay as they are. Each body takes the presented envelope (`shown`) and nothing else. */

interface EnvelopeVariant {
    readonly key: string;
    readonly match: (shown: Presented) => boolean;
    readonly component: Component;
}

const VARIANTS: readonly EnvelopeVariant[] = [
    { key: `post`, match: (shown) => shown.kind === `post`, component: PostBody },
    { key: `article`, match: (shown) => shown.kind === `article`, component: ArticleBody },
    { key: `work`, match: () => true, component: WorkBody },
];

export const variantOf = (shown: Presented): Component => (VARIANTS.find((variant) => variant.match(shown)) ?? VARIANTS.at(-1)!).component;
