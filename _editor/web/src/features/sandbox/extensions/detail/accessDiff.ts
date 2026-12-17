import { routeOfPower } from "@intentic/extension-manifest";
import type { IconName } from "@intentic/ui";
import { isAgentRunsPower } from "../../../../models/jobs/agentRunJobs";

// A list of powers (the sentences an update or an approval puts to the owner) as what they reach. Routes with the same
// method under the same parent fold into one line, the parent once and each last segment beside it, so five routes
// under /system/devices/*/stacks/ read as one line, not five sentences. Starting agent runs leads, since it is the one
// that spends the owner's subscriptions; every other power keeps its sentence.

export type AccessLine =
    | {
          readonly kind: `routes`;
          readonly key: string;
          /** `GET`, `POST`…, or empty for a route declared without one. */
          readonly method: string;
          readonly glyph: IconName;
          /** Up to and including the last `/`. */
          readonly parent: string;
          readonly leaves: readonly string[];
      }
    | { readonly kind: `agent-runs`; readonly key: string; readonly sentence: string }
    | { readonly kind: `other`; readonly key: string; readonly sentence: string };

// A read only looks; anything else may change what it touches, and a route with no method may do either. The same marks
// the extension's Sandbox access section draws its routes with (ExtensionReach.vue).
const READS = new Set([`GET`, `HEAD`]);
const routeGlyph = (method: string): IconName => (method === `` ? `arrows-h` : READS.has(method) ? `eye` : `pencil`);
export const readsOnly = (method: string): boolean => READS.has(method);

export const accessLinesOf = (powers: readonly string[]): AccessLine[] => {
    const runs: AccessLine[] = [];
    // In the order each line first appears; a route group is filled in as later routes join it.
    const order: (AccessLine | string)[] = [];
    const groups = new Map<string, { readonly parent: string; readonly method: string; readonly leaves: string[] }>();
    for (const power of powers) {
        const route = isAgentRunsPower(power) ? undefined : routeOfPower(power);
        if (route === undefined) {
            (isAgentRunsPower(power) ? runs : order).push({ kind: isAgentRunsPower(power) ? `agent-runs` : `other`, key: power, sentence: power });
            continue;
        }
        const cut = route.path.lastIndexOf(`/`);
        const key = `${route.method} ${route.path.slice(0, cut + 1)}`;
        const leaf = route.path.slice(cut + 1);
        const group = groups.get(key);
        if (group === undefined) {
            groups.set(key, { parent: route.path.slice(0, cut + 1), method: route.method, leaves: leaf === `` ? [] : [leaf] });
            order.push(key);
        } else if (leaf !== `` && !group.leaves.includes(leaf)) {
            group.leaves.push(leaf);
        }
    }
    const lines = order.map((entry): AccessLine => {
        if (typeof entry !== `string`) {
            return entry;
        }
        const { parent, method, leaves } = groups.get(entry) ?? { parent: entry, method: ``, leaves: [] };
        return { kind: `routes`, key: entry, method, glyph: routeGlyph(method), parent, leaves };
    });
    return [...runs, ...lines];
};
