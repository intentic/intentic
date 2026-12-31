import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import type { CdpLine } from "./cdp-line.js";

// The pill the owner sees on a page of their own browser while an agent of this sandbox has it attached (site-filter-
// proxy.ts): small, in a corner, never in the way of a click, and gone when the agent lets go of the page. Drawn through
// the proxy's own DevTools session on the page, never the agent's, in a world of its own (an isolated world: the page's
// scripts see the host element, not its contents, which sit in a closed shadow root) and again on every document the
// page loads while attached. Not a security indicator: a page can remove it; it tells the owner what is going on.

const WORLD = "intentic-agent-marker";
const ATTRIBUTE = "data-intentic-agent-marker";

// Idempotent, so the run on the current document and the run on each new one may both happen; top frame only, since a
// script added this way runs in every frame of the page's process.
const drawScript = (text: string): string => `(() => {
    if (window.top !== window) return;
    const draw = () => {
        if (document.querySelector("[${ATTRIBUTE}]")) return;
        const host = document.createElement("intentic-agent-marker");
        host.setAttribute("${ATTRIBUTE}", "");
        host.setAttribute("aria-hidden", "true");
        host.style.cssText = "all: initial; position: fixed; right: 12px; bottom: 12px; z-index: 2147483647; pointer-events: none;";
        const pill = document.createElement("div");
        pill.textContent = ${JSON.stringify(text)};
        pill.style.cssText = "font: 500 12px/1.3 system-ui, sans-serif; color: #2b1d00; background: #f4b740; border-radius: 999px; padding: 4px 10px; box-shadow: 0 1px 3px rgba(0,0,0,.35); opacity: .9; white-space: nowrap;";
        host.attachShadow({ mode: "closed" }).append(pill);
        document.documentElement.append(host);
    };
    if (document.documentElement) draw(); else document.addEventListener("DOMContentLoaded", draw, { once: true });
})()`;

const ERASE_SCRIPT = `document.querySelectorAll("[${ATTRIBUTE}]").forEach((host) => host.remove())`;

export interface PageMarker {
    // A client of the proxy has this page attached: draw the pill, if it is not already drawn for another.
    readonly show: (targetId: string) => void;
    // One client let go of it: erase the pill once none holds it.
    readonly hide: (targetId: string) => void;
    // Erase every pill still drawn, before the proxy closes its line.
    readonly dispose: () => Promise<void>;
}

const AttachedSchema = z.looseObject({ sessionId: z.string() });
const WorldSchema = z.looseObject({ executionContextId: z.number().int() });

interface Drawn {
    holders: number;
    // The proxy's session on the page, once attached; undefined when drawing failed.
    readonly session: Promise<string | undefined>;
}

/** Pills drawn with `text` through `line`; a failure is logged and costs the agent nothing. */
export const createPageMarker = (line: CdpLine, text: string, log: (message: string) => void): PageMarker => {
    const drawn = new Map<string, Drawn>();

    const draw = async (targetId: string): Promise<string | undefined> => {
        try {
            const script = drawScript(text);
            const { sessionId } = AttachedSchema.parse(await line.send("Target.attachToTarget", { targetId, flatten: true }));
            const [, , worldRaw] = await Promise.all([
                line.send("Page.enable", {}, sessionId),
                line.send("Page.addScriptToEvaluateOnNewDocument", { source: script, worldName: WORLD, runImmediately: true }, sessionId),
                line.send("Page.createIsolatedWorld", { frameId: targetId, worldName: WORLD }, sessionId),
            ]);
            const world = WorldSchema.parse(worldRaw);
            await line.send("Runtime.evaluate", { expression: script, contextId: world.executionContextId }, sessionId);
            return sessionId;
        } catch (error) {
            log(`the agent's marker was not drawn on page ${targetId}: ${errorMessage(error)}`);
            return undefined;
        }
    };

    // The pill erased and the proxy's session let go of, which takes the script for new documents with it.
    const erase = async (targetId: string, session: Promise<string | undefined>): Promise<void> => {
        const sessionId = await session;
        if (sessionId === undefined) {
            return;
        }
        try {
            const world = WorldSchema.parse(await line.send("Page.createIsolatedWorld", { frameId: targetId, worldName: WORLD }, sessionId));
            await line.send("Runtime.evaluate", { expression: ERASE_SCRIPT, contextId: world.executionContextId }, sessionId);
        } catch {
            // a page that closed or navigated away took its pill with it.
        }
        // a session the browser already ended needs no letting go.
        await line.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
    };

    return {
        show: (targetId) => {
            const current = drawn.get(targetId);
            if (current !== undefined) {
                current.holders += 1;
                return;
            }
            drawn.set(targetId, { holders: 1, session: draw(targetId) });
        },
        hide: (targetId) => {
            const current = drawn.get(targetId);
            if (current === undefined) {
                return;
            }
            current.holders -= 1;
            if (current.holders <= 0) {
                drawn.delete(targetId);
                void erase(targetId, current.session);
            }
        },
        dispose: async () => {
            const all = [...drawn.entries()];
            drawn.clear();
            await Promise.all(all.map(([targetId, current]) => erase(targetId, current.session)));
        },
    };
};
