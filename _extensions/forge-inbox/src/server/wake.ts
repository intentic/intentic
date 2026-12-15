import { randomUUID } from "node:crypto";
import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import type { Item } from "../wire.js";
import { briefOf, refOf, wordsOf } from "./brief.js";
import { FORGE_PROVIDER, type ForgeDaemon, type ForgeItem, type ListenerMessage } from "./daemon.js";
import type { StateDocument } from "./state.js";

/* WAKING AN AGENT ON A NEW ISSUE, A NEW PULL REQUEST OR A PULL REQUEST'S CHECKS FAILING, through this extension's own
   listener source (`forge`), the way Product health wakes on what PostHog finds: the sandbox's scheduler decides, not
   this backend. The daemon's listener door runs the message through each automation's filters (its channel is the
   repository, its sender the login that opened it), the owner's floor for a stranger's report (`strangers: "report"`:
   anybody who can open an issue wrote part of it), the day's ceiling, held wakes and the fire journal. One thread per
   item, so its later turns continue one conversation. No automation listening is the ordinary case, and costs nothing.

   The frames say what became of the wake; the conversation it opened is kept by item, so the row shows that agent too. */

export type Transition = `issue_new` | `pull_new` | `checks_failing`;

// How long a wake is followed for the conversation it opens; the turn itself runs on regardless.
const FOLLOW_MS = 10 * 60_000;

const FrameSchema = z.looseObject({
    opened: z.looseObject({ conversationId: z.string().optional() }).optional(),
    heldWake: z.looseObject({ conversationId: z.string().optional() }).optional(),
    failed: z.string().optional(),
    steered: z.boolean().optional(),
    end: z.boolean().optional(),
});
type Frame = z.infer<typeof FrameSchema>;

const frameOf = (line: string): Frame | undefined => {
    try {
        const parsed = FrameSchema.safeParse(JSON.parse(line));
        return parsed.success ? parsed.data : undefined;
    } catch {
        // allow(silent-catch): a line that is not JSON is not one of the door's decisions; the next line may be.
        return undefined;
    }
};

/** What appeared or turned since the last round. A repository's first round only learns what is there: an install must
 *  not wake an agent on every issue already open. */
export const transitionsOf = (items: readonly Item[], seen: Readonly<Record<string, number>>, failing: Readonly<Record<string, string>>, firstRound: boolean): [Item, Transition][] =>
    firstRound
        ? []
        : items.flatMap((item): [Item, Transition][] => {
              if (seen[item.id] === undefined) {
                  return [[item, item.kind === `issue` ? `issue_new` : `pull_new`]];
              }
              const pull = item.pull;
              return pull !== undefined && pull.checks === `failure` && failing[item.id] !== pull.headSha ? [[item, `checks_failing`]] : [];
          });

export interface WakeDeps {
    readonly daemon: Pick<ForgeDaemon, `dispatch` | `item`>;
    readonly state: StateDocument;
    readonly log: (message: string) => void;
    readonly login: (repo: string) => string | undefined;
    readonly now: () => number;
}

/** The message an item's wake carries: the brief in `extra`, with what somebody else wrote under `untrusted`. */
const messageOf = (item: Item, transition: Transition, detail: ForgeItem | undefined, login: string | undefined, now: number): ListenerMessage => ({
    provider: FORGE_PROVIDER,
    type: transition,
    id: randomUUID(),
    // The repository, as the automation's channel filter names it.
    channelId: item.repo,
    thread: item.id,
    author: { id: item.author ?? item.host, name: item.author ?? item.host },
    content: `${refOf(item)} ${item.title}`,
    timestamp: new Date(now).toISOString(),
    extra: {
        itemId: item.id,
        repo: item.repo,
        project: item.project,
        host: item.host,
        kind: item.kind,
        number: item.number,
        url: item.url,
        // What somebody other than the connected account wrote; the brief fences the same text.
        untrusted: wordsOf(item, detail, login).outside,
        brief: briefOf(item, detail, { login, now }),
    },
});

// Reads the door's frames until they say what became of the wake, then lets the stream go.
const follow = async (deps: WakeDeps, response: Response, itemId: string): Promise<void> => {
    const reader = response.body?.getReader();
    if (reader === undefined) {
        return;
    }
    const decoder = new TextDecoder();
    const deadline = deps.now() + FOLLOW_MS;
    let buffer = ``;
    try {
        for (let chunk = await reader.read(); !chunk.done && deps.now() < deadline; chunk = await reader.read()) {
            buffer += decoder.decode(chunk.value, { stream: true });
            const lines = buffer.split(`\n`);
            buffer = lines.pop() ?? ``;
            for (const frame of lines.map(frameOf)) {
                const conversationId = frame?.opened?.conversationId ?? frame?.heldWake?.conversationId;
                if (conversationId !== undefined) {
                    await deps.state.update((state) => ({ ...state, woken: { ...state.woken, [itemId]: conversationId } }));
                    return;
                }
                if (frame?.failed !== undefined) {
                    deps.log(`the wake on ${itemId} failed: ${frame.failed}`);
                }
                if (frame?.steered === true || frame?.end === true) {
                    return;
                }
            }
        }
    } finally {
        // allow(silent-catch): the stream may already be closed, and the turn runs on regardless.
        await reader.cancel().catch(() => undefined);
    }
};

/** Hands one item's transition to the listener door, and follows it for the conversation it opens. */
export const wakeOn = async (deps: WakeDeps, item: Item, transition: Transition): Promise<void> => {
    try {
        const detail = await deps.daemon.item({ repo: item.repo, kind: item.kind, number: item.number }).catch((error: Error) => {
            deps.log(`could not read ${item.id} whole for its wake, so it carries its title alone: ${errorMessage(error)}`);
            return undefined;
        });
        const response = await deps.daemon.dispatch(messageOf(item, transition, detail, deps.login(item.repo), deps.now()));
        if (!response.ok) {
            deps.log(`the sandbox refused the wake on ${item.id} (${response.status}): ${(await response.text()).slice(0, 300)}`);
            return;
        }
        await follow(deps, response, item.id);
    } catch (error) {
        deps.log(`could not wake anyone on ${item.id}: ${errorMessage(error)}`);
    }
};
