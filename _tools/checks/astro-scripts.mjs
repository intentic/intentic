// No `<script` inside an .astro frontmatter. Vite's dependency scanner reads an .astro file as an HTML type and
// regex-lifts every `<script>…</script>` out of the raw bytes, frontmatter string literals included, then parses the
// text as TypeScript and resolves its imports as real ones. A code sample holding a script tag therefore kills
// `astro dev` at the scan — before Astro's parser runs — with a rolldown parse error pointing at a virtual module.
// Keep such samples in a .ts module and import them. Scripts in the template half, below the frontmatter, are real
// scripts and are what the scanner is for.
const SCRIPT_TAG = /<script[\s>]/i;

// The lines between the two fences; a file that opens with none has template scripts alone.
const frontmatterScripts = (text) => {
    const lines = text.split("\n");
    const close = lines[0].trim() === "---" ? lines.findIndex((line, index) => index > 0 && line.trim() === "---") : 0;
    return lines
        .slice(0, close === -1 ? undefined : close)
        .flatMap((line, index) => (SCRIPT_TAG.test(line) ? [{ line: index + 1, why: "move this sample to a .ts module and import it; vite's dep scan parses it as TypeScript where it sits" }] : []));
};

export const rules = [
    {
        id: "astro-scripts",
        subjects: (path) => path.endsWith(".astro"),
        allow: false,
        find: frontmatterScripts,
        heading: "Script tags inside .astro frontmatter",
    },
];
