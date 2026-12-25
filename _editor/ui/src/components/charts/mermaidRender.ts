import { mermaidTheme } from "./mermaidTheme.js";
import { ICONS } from "../../icons/iconSets.js";
import { glyphBody } from "../../icons/glyph.js";
import { loadChunk } from "../../lib/loadChunk.js";

// One shared mermaid module: config, measuring area, and diagram registry are singletons, but a page can hold several
// diagrams. Owns the id counter (per-instance would collide across diagrams), keeps initialize+render atomic so a theme
// flip can't land between them, and lazy-imports the megabyte library.

let ids = 0;
let iconPackRegistered = false;
let queue: Promise<unknown> = Promise.resolve();

// Deadline so a hung import or layout can't strand the diagram in "not yet" or block the queue behind it.
const DRAW_BUDGET_MS = 15_000;

// A timed-out render may still finish after `bounded` returns; deliberate, since unblocking the queue for the rest of
// the page matters more than that stale result.
const bounded = async (work: Promise<string>): Promise<string> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`mermaid did not draw within ${DRAW_BUDGET_MS}ms`)), DRAW_BUDGET_MS);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
};

// Resolves to SVG or rejects (bad syntax, unknown diagram type, or the deadline); caller falls back to source. `strict`
// sanitizes labels like surrounding prose; `suppressErrorRendering` turns mermaid's own error card into a rejection.
export const renderMermaid = (code: string, scheme: "light" | "dark", font: string): Promise<string> => {
    const work = async (): Promise<string> => {
        const mermaid = (await loadChunk(() => import(`mermaid`))).default;
        if (!iconPackRegistered) {
            mermaid.registerIconPacks([
                {
                    name: `intentic`,
                    icons: {
                        prefix: `intentic`,
                        width: 24,
                        height: 24,
                        icons: Object.fromEntries(Object.entries(ICONS).map(([name, glyph]) => [name, { body: glyphBody(glyph) }])),
                    },
                },
            ]);
            iconPackRegistered = true;
        }
        mermaid.initialize({ startOnLoad: false, securityLevel: `strict`, suppressErrorRendering: true, ...mermaidTheme(scheme, font) });
        // Renders into a clipped offscreen container so mermaid measuring doesn't attach to body and cause viewport scrollbar flicker.
        const offscreen = typeof document !== `undefined` ? document.createElement(`div`) : undefined;
        if (offscreen !== undefined) {
            offscreen.style.cssText = `position:fixed;top:-9999px;left:-9999px;width:0;height:0;overflow:hidden;contain:strict;pointer-events:none;`;
            document.body.appendChild(offscreen);
        }
        try {
            const { svg } = await mermaid.render(`md-mermaid-${(ids += 1)}`, code, offscreen);
            return svg;
        } finally {
            offscreen?.remove();
        }
    };
    const start = (): Promise<string> => bounded(work());
    // Both arms run `start`: one diagram's refusal must not stop the next one from being drawn.
    const next = queue.then(start, start);
    queue = next.catch(() => undefined);
    return next;
};
