// No `@layer` inside a single-file component's `<style>` block (why: lib/style-layers.mjs). A component's own CSS stays
// unlayered; layered rules belong in the app's global stylesheets, where the order of every layer is set once. A site that is
// right to declare one says why with `/* allow(vue-style-layers): <reason> */`.
import { layersInStyles } from "./lib/style-layers.mjs";

export const rules = [
    {
        id: "vue-style-layers",
        subjects: (path) => path.endsWith(`.vue`),
        find: (text) => (text.includes(`@layer`) ? layersInStyles(text).map((line) => ({ line, why: `` })) : []),
        heading: `\`@layer\` inside a component's <style>: unlayered CSS is what beats Tailwind's layered utilities, and a layer declared from one component reorders the cascade the whole app shares, so leave the component's CSS unlayered and keep layered rules in the global stylesheets`,
    },
];
