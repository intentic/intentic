import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { compile } from "tailwindcss";

const require = createRequire(import.meta.url);

// Tailwind's compiler does not touch the filesystem itself; `@import` is resolved by whatever the caller supplies.
// Relative ids resolve against the importing sheet's directory; a bare one is the framework itself.
const loadStylesheet = async (id: string, base: string): Promise<{ path: string; base: string; content: string }> => {
    const path = id.startsWith(`.`) ? join(base, id) : require.resolve(id === `tailwindcss` ? `tailwindcss/index.css` : id);
    return { path, base: dirname(path), content: readFileSync(path, `utf8`) };
};

/**
 * What Tailwind writes for `sheet`, whose imports are relative to the repository, given the class names `candidates` beside
 * the ones it promises itself. A compiler of its own each time: one kept from before still holds its last candidates.
 */
export const tailwindSheet = async (sheet: string, candidates: readonly string[] = []): Promise<string> =>
    (await compile(sheet, { base: repoRoot(import.meta.url), loadStylesheet })).build([...candidates]);
