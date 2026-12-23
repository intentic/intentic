import { AsyncLocalStorage } from "node:async_hooks";
import { oneLine } from "@intentic/base/one-line";
import { detailOf } from "@intentic/browser/calls";
import type { McpTool } from "@intentic/sandbox-contract/peer-mcp-server";

// WHAT AN AGENT DID IN THE BROWSER, one line per call, told to the app as each call ends: it keeps the list the person
// reads in its Agents card and says each in their language. What of a call may be read back is @intentic/browser's calls.ts;
// a tool that knows better than its arguments do (the site it worked on, the name of the button behind a ref) says so
// while it runs. The person's own browsing is nobody's call, so none of it is here.

export interface Act {
    readonly tool: string;
    // The one thing about it worth reading back: a button's name, a file, an account.
    readonly what?: string;
    // The site it was on.
    readonly site?: string;
    readonly ok: boolean;
}

const WHAT_LIMIT = 60;

const running = new AsyncLocalStorage<{ what?: string; site?: string }>();

/** Says what the call running now is about, for its line in the list. */
export const about = (said: { readonly what?: string; readonly site?: string }): void => {
    const act = running.getStore();
    if (act === undefined) {
        return;
    }
    if (said.site !== undefined) {
        act.site = said.site;
    }
    if (said.what !== undefined) {
        act.what = oneLine(said.what, WHAT_LIMIT);
    }
};

const argumentsOf = (args: unknown): Readonly<Record<string, unknown>> => (typeof args === `object` && args !== null ? { ...args } : {});

/** The same tool, each of its calls told once it has ended, whether it was done or refused. */
export const listed = <Ctx>(entry: McpTool<Ctx>, tell: (ctx: Ctx, act: Act) => void): McpTool<Ctx> => ({
    ...entry,
    call: (args, ctx) => {
        const what = detailOf(entry.name, argumentsOf(args));
        const act = what === `` ? {} : { what };
        return running.run(act, async () => {
            try {
                const answer = await entry.call(args, ctx);
                tell(ctx, { ...act, tool: entry.name, ok: answer[`isError`] !== true });
                return answer;
            } catch (error) {
                tell(ctx, { ...act, tool: entry.name, ok: false });
                throw error;
            }
        });
    },
});
