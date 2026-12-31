import { brokenBy, faultsIn } from "./faults.ts";
import { regexFaults } from "./regex-faults.ts";

const brokenLines = (text: string, path = "a.ts"): string[] => faultsIn(path, text).map((fault) => brokenBy(text, fault));

test("a condition is taken always and never, and its comparison turned around and moved by one", () => {
    expect(brokenLines("if (count > 3) stop();")).toEqual([
        "if (false) stop();",
        "if (true) stop();",
        "if (count <= 3) stop();",
        "if (count >= 3) stop();",
        "if (count > 4) stop();",
        "if (count > 3) ;",
    ]);
});

test("a pattern loses its anchor, a member of its class and its flag, and its replacement text", () => {
    const found = brokenLines(`const clean = (text: string) => text.replace(/^[&<]/g, "&amp;");`);
    expect(found).toContain(`const clean = (text: string) => text.replace(/^[<]/g, "&amp;");`);
    expect(found).toContain(`const clean = (text: string) => text.replace(/[&<]/g, "&amp;");`);
    expect(found).toContain(`const clean = (text: string) => text.replace(/^[&<]/, "&amp;");`);
    expect(found).toContain(`const clean = (text: string) => text.replace(/^[&<]/g, "");`);
});

test("every broken pattern still compiles", () => {
    for (const literal of ["/^a|b$/iu", "/[\\]\\-x]+/gu", "/[^\\s\\u0000-\\u001f]/u", "/\\[[a-z]\\]/", "/(?<year>\\d{4})-(?:\\d\\d)/u"]) {
        for (const { text } of regexFaults(literal)) {
            const cut = text.lastIndexOf("/");
            expect(() => new RegExp(text.slice(1, cut), text.slice(cut + 1))).not.toThrow();
        }
    }
});

test("types, imports, log lines, prose and a fallback only the type checker wants are left alone", () => {
    const text = [
        `import { a } from "./a.js";`,
        `type Kind = "x" | "y";`,
        `interface Wide { readonly on: true }`,
        `log.info("starting now");`,
        `const words = "a sentence for a person";`,
        `const first = list[0] ?? "";`,
    ].join("\n");
    expect(faultsIn("a.ts", text).map(({ was }) => was)).toEqual([]);
});

test("a component is broken in its script and in what decides whether something is shown", () => {
    const text = `<script setup lang="ts">\nconst open = !props.shut;\n</script>\n<template>\n    <p v-if="open">hello</p>\n</template>\n`;
    const found = faultsIn("a.vue", text);
    expect(found.map(({ line, kind }) => [line, kind])).toEqual([
        [2, "! dropped"],
        [5, "v-if always false"],
        [5, "v-if always true"],
    ]);
    expect(brokenBy(text, found[0] ?? { start: 0, end: 0, text: "" })).toContain("const open = props.shut;");
});

test("a fault keeps its id when the code around it moves, and two alike on one line have their own", () => {
    const line = "const both = a === 1 && b === 1;";
    const before = faultsIn("a.ts", `${line}\n`);
    const after = faultsIn("a.ts", `// one line more\n\n    ${line}\n`);
    expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
    expect(new Set(before.map(({ id }) => id)).size).toBe(before.length);
});
