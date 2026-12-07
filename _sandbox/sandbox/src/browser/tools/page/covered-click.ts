import { z } from "zod";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { opt } from "../../../opt.js";
import { keyText, type ParsedSnapshot, type SnapNode } from "./snapshot-tree.js";

// A pointer action on an element something else covers fails in about a second, naming the cover, instead of retrying for
// the whole 30 s action timeout (browser-tools.ts ACTION_TIMEOUT_MS): measured on a fixed overlay, browser_click answered
// "TimeoutError … <div id="ov"></div> intercepts pointer events" after 30,012 ms (2026-11-30). Before the action goes
// on, the router hit-tests the element's centre through browser_evaluate on the same target, so the backend resolves
// the ref or selector exactly as the action will. Only a cover that stays put at every scroll alignment Playwright's
// retries try, and shows no sign of going away, is refused: one that changes between looks, animates (a spinner), is
// marked busy or loading, or a target still moving, goes on to the action's own wait, as does anything the check cannot
// see (an element off-screen or not yet laid out).
//
// The verdict comes back as a thrown error on purpose: browser_evaluate waits upstream's settle (350 ms here) after a
// function that returns, and none after one that throws (playwright-core 1.64 waitForCompletion), so a clear target
// costs ~15 ms instead of ~370 ms. Should upstream ever settle after a throw too, the check only gets slower.

/** The pointer actions checked, and the arguments naming their targets. */
export const COVER_CHECKED = new Map<string, readonly string[]>([
    ["browser_click", ["target"]],
    ["browser_hover", ["target"]],
    ["browser_drag", ["startTarget", "endTarget"]],
]);

const MARK = "intentic-hit:";

// The pause between looks: a cover is refused once two looks 150 ms apart saw it where the action starts and at each of
// three scroll alignments, about 1.1 s in all.
const GAP_MS = 150;

// Runs in the page, on the target element. Kept as source: it is evaluated there, never in this process.
const HIT_TEST = `async (target) => {
  const report = (verdict) => { throw new Error(${JSON.stringify(MARK)} + JSON.stringify(verdict)); };
  const TRANSIENT = /(^|[-_\\s])(load|loading|loader|spinner|spin|busy|progress|skeleton|shimmer|toast|snackbar)/i;
  const parentOf = (node) => node.assignedSlot || node.parentElement || (node.parentNode && node.parentNode.host) || null;
  const inside = (node) => { for (let at = node; at; at = parentOf(at)) if (at === target) return true; return false; };
  const deepHit = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
    return hit;
  };
  const IMPLICIT = { DIALOG: "dialog", BUTTON: "button", NAV: "navigation", HEADER: "banner", FOOTER: "contentinfo", ASIDE: "complementary", FORM: "form", MAIN: "main", SECTION: "region", IMG: "img", IFRAME: "iframe" };
  const roleOf = (el) => el.getAttribute("role") || (el.tagName === "A" && el.hasAttribute("href") ? "link" : IMPLICIT[el.tagName] || "");
  const nameOf = (el) => {
    const label = (el.getAttribute("aria-label") || "").trim();
    if (label) return label;
    const by = (el.getAttribute("aria-labelledby") || "").split(/\\s+/).filter(Boolean);
    return by.map((id) => (document.getElementById(id) || {}).textContent || "").join(" ").trim().replace(/\\s+/g, " ");
  };
  const textOf = (el) => String(el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 80);
  const describe = (el) => ({ tag: el.tagName.toLowerCase(), id: el.id || "", cls: typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 3).join(" ") : "", role: roleOf(el), name: nameOf(el), text: textOf(el) });
  const chainOf = (el) => { const chain = []; for (let at = el; at && at !== document.body && at !== document.documentElement && chain.length < 8; at = parentOf(at)) chain.push(describe(at)); return chain; };
  const holds = (el) => { for (let at = target; at; at = parentOf(at)) if (at === el) return true; return false; };
  // The overlay itself: the outermost ancestor of the hit element that does not also hold the target.
  const coverOf = (hit) => { let cover = hit; for (let at = parentOf(hit); at && at !== document.body && at !== document.documentElement && !holds(at); at = parentOf(at)) cover = at; return cover; };
  const LOADING = '[class*="spin" i],[class*="load" i],[class*="progress" i],[class*="skeleton" i],[class*="shimmer" i]';
  const transient = (cover) => {
    if (TRANSIENT.test(String(cover.id) + " " + (typeof cover.className === "string" ? cover.className : "")) || cover.querySelector(LOADING)) return "it looks like a loading screen";
    if ((cover.closest && cover.closest('[aria-busy="true"]')) || cover.querySelector('[aria-busy="true"],[role="progressbar"],progress,[role="status"]')) return "it is marked busy";
    if (typeof cover.getAnimations === "function" && cover.getAnimations({ subtree: true }).some((a) => a.playState === "running")) return "it is animating";
    return "";
  };
  if (!target.isConnected) report({ state: "unknown" });
  // allow(primitive-tiers): this runs in the page, where @intentic/base's sleep does not exist.
  const pause = () => new Promise((resolve) => setTimeout(resolve, ${GAP_MS}));
  const outside = (r) => r.left + r.width / 2 < 0 || r.top + r.height / 2 < 0 || r.left + r.width / 2 >= innerWidth || r.top + r.height / 2 >= innerHeight;
  // One look at the target's centre: what the pointer would land on there, or a report that ends the check.
  const look = () => {
    const r = target.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || outside(r)) report({ state: "unknown" });
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = deepHit(x, y);
    if (!hit || inside(hit)) report({ state: "clear" });
    const cover = coverOf(hit);
    const why = transient(cover);
    if (why) report({ state: "transient", why });
    return { cover, hit, x, y };
  };
  // Two looks a pause apart at one scroll position: the same cover, and the target where it was.
  const steady = async () => {
    const first = look();
    await pause();
    const second = look();
    if (first.cover !== second.cover) report({ state: "transient", why: "the covering element changed" });
    if (Math.abs(first.x - second.x) > 1 || Math.abs(first.y - second.y) > 1) report({ state: "transient", why: "the element is moving" });
    return first;
  };
  const started = Date.now();
  // Where the action itself starts: scrolled into view only if it is not.
  if (typeof target.scrollIntoViewIfNeeded === "function") target.scrollIntoViewIfNeeded(true);
  else if (outside(target.getBoundingClientRect())) target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const covered = await steady();
  // Covered there, then at each alignment Playwright's own retries scroll to: a sticky header or footer covers it at one
  // and not another, and then the action finds its way.
  // allow(product-polling): three alignments, each a scroll and two looks a pause apart, since steadiness is a sample over time with no event for it; a fixed count, inside one check.
  for (const block of ["center", "start", "end"]) {
    target.scrollIntoView({ block, inline: "center", behavior: "instant" });
    await pause();
    await steady();
  }
  target.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const label = Array.from(target.labels || []).some((l) => l === covered.hit || l.contains(covered.hit));
  report({ state: "covered", x: Math.round(covered.x), y: Math.round(covered.y), ms: Date.now() - started, cover: describe(covered.cover), chain: chainOf(covered.hit), label });
}`;

const Described = z.object({ tag: z.string(), id: z.string(), cls: z.string(), role: z.string(), name: z.string(), text: z.string() });
type DescribedElement = z.infer<typeof Described>;

const VerdictSchema = z.discriminatedUnion("state", [
    z.object({ state: z.literal("clear") }),
    z.object({ state: z.literal("unknown") }),
    z.object({ state: z.literal("transient"), why: z.string() }),
    z.object({ state: z.literal("covered"), x: z.number(), y: z.number(), ms: z.number(), cover: Described, chain: z.array(Described), label: z.boolean() }),
]);
export type CoverVerdict = z.infer<typeof VerdictSchema>;

const ErrorTextSchema = z.looseObject({ content: z.array(z.looseObject({ type: z.literal("text"), text: z.string() })).min(1) });

/** The verdict a hit test answered with, or undefined for any other answer (an unknown ref, a modal, a backend error). */
export const verdictOf = (answer: RpcMessage): CoverVerdict | undefined => {
    const text = ErrorTextSchema.safeParse(answer.result).data?.content.map((block) => block.text).join("\n") ?? "";
    const at = text.indexOf(MARK);
    if (at === -1) {
        return undefined;
    }
    const line = text.slice(at + MARK.length).split("\n")[0] ?? "";
    try {
        return VerdictSchema.safeParse(JSON.parse(line)).data;
    } catch {
        // allow(silent-catch): an unreadable verdict is no verdict; the action goes on to its own wait.
        return undefined;
    }
};

/** The browser_evaluate call that hit-tests one target. */
export const hitTestCall = (target: string, element: string | undefined): NonNullable<RpcMessage["params"]> => ({
    name: "browser_evaluate",
    arguments: { target, function: HIT_TEST, ...opt("element", element) },
});

const preview = (el: DescribedElement): string => `<${el.tag}${el.id === "" ? "" : ` id="${el.id}"`}${el.cls === "" ? "" : ` class="${el.cls}"`}>${el.text === "" ? "" : ` "${el.text}"`}`;

// The element in the latest snapshot the cover is: the first of the hit element's ancestors whose role and name a
// snapshot node carries, or the page's one dialog when the cover is an unnamed one.
const coverInSnapshot = (snapshot: ParsedSnapshot | undefined, chain: readonly DescribedElement[]): SnapNode | undefined => {
    if (snapshot === undefined) {
        return undefined;
    }
    const nodes = [...snapshot.byRef.values()];
    for (const el of chain) {
        const name = el.name === "" ? el.text : el.name;
        const found = el.role === "" || name === "" ? undefined : nodes.find((node) => node.role === el.role && node.name === name);
        if (found !== undefined) {
            return found;
        }
    }
    const dialogs = nodes.filter((node) => node.role === "dialog" || node.role === "alertdialog");
    return chain.some((el) => el.role === "dialog" || el.role === "alertdialog") && dialogs.length === 1 ? dialogs[0] : undefined;
};

/** Why a covered action was not sent, with what covers it and how to clear it. */
export const coveredMessage = (target: string, verdict: Extract<CoverVerdict, { state: "covered" }>, snapshot: ParsedSnapshot | undefined): string => {
    const own = snapshot?.byRef.get(target);
    const named = own === undefined ? target : `${target} (${keyText(own, { drop: new Set(["active"]) }).replace(/ \[ref=[^\]]+\]/u, "")})`;
    const known = coverInSnapshot(snapshot, [verdict.cover, ...verdict.chain]);
    const lines = [
        `Not done: ${named} is covered. At its centre (${verdict.x}, ${verdict.y}) the pointer lands on ${preview(verdict.cover)}, which stayed there for ${(verdict.ms / 1000).toFixed(1)} s; the action would only have waited out its timeout.`,
        ...(known === undefined ? [] : [`Covering it: ${keyText(known, { drop: new Set(["active"]) })}`]),
        verdict.label
            ? "It sits under its own label: act on the label (its text) instead."
            : "Clear it first: close the dialog or banner (its close, cancel or accept button; browser_press_key Escape closes many), wait for a loading screen to go (browser_wait_for), or scroll the element into view; then try again.",
    ];
    return lines.join("\n");
};
