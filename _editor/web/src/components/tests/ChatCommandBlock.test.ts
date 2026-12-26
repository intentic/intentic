import "@intentic/testing/dom";
import { repoRoot } from "@intentic/constants/node";
import { waitFor } from "@intentic/testing/bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mounting } from "../../testing/mounting";
import ChatCommandBlock from "../ChatCommandBlock.vue";

/* The dark-mode colour flip: the `--shiki-dark` every coloured span carries inline and the code.css rule keying off it
   are two halves of one contract, tested together since either alone fails silently. */

const mount = mounting();

it(`flips a token to its dark value in dark mode, over the inline light one`, () => {
    const css = readFileSync(join(repoRoot(import.meta.url), `_editor/ui/src/styles/code.css`), `utf8`);
    // `!important`, or the inline light `color` wins.
    expect(css).toMatch(/\[data-mode="dark"\]\s*\[style\*="--shiki-dark"\]\s*\{[^{}]*color:\s*var\(--shiki-dark\)\s*!important/);
});

it(`carries a dark value on every coloured span`, async () => {
    const element = mount(ChatCommandBlock, {
        program: { text: `rm -rf /tmp/film-ws | tail -25`, language: `bash`, truncated: false, spans: [{ start: 0, end: 6 }] },
    });
    const coloured = (): HTMLElement[] => [...element.querySelectorAll<HTMLElement>(`pre span`)].filter((span) => span.style.color !== ``);
    // The grammar comes with a chunk of its own; an unsupported language would render plain, which is no failure.
    await waitFor(() => expect(coloured().length).toBeGreaterThan(0), { timeout: 10_000 });
    expect(coloured().every((span) => span.style.getPropertyValue(`--shiki-dark`) !== ``)).toBe(true);
});
