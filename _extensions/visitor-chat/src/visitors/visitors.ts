import type { ContactEntry, ContactSource, HostQuery, SandboxQuerySpec } from "@intentic/extension-api";
import { sandboxPoll } from "@intentic/extension-api";
import { host } from "../host";
import { t } from "../i18n.js";
import { type VisitorChat, VisitorChatSchema, VisitorLiveSchema, type VisitorSummary, VISITORS_ROUTE, VisitorsSchema } from "../wire";
import { lineOf as wordsOf } from "./standing";

/* THE WEBSITE'S VISITORS AS THE CONTACTS PAGE LISTS THEM (2026-12-31): the backend's own list of them, kept in hand from
   activation so the page and its tile know who waits while both are closed. Every message rewrites its conversation's file,
   which reads this again at once (the manifest's `contributes.files`). */

/** Who may read a visitor's chat, and is rung for one: what the backend holds its routes to. */
const mayAnswer = (): boolean => [`owner`, `maintainer`].includes(host().sandbox.tier());

// What no file write announces is only a clock running out, whose turn writes the file itself: this is the backstop.
const POLL_MS = 60_000;

const listQuery = (): HostQuery<readonly VisitorSummary[]> => ({
    queryKey: host().sandbox.key(`visitor-chats`, `list`),
    queryFn: async () => VisitorsSchema.parse(await host().backend.json(VISITORS_ROUTE)).visitors,
    staleTime: 0,
});

const { state: visitors, start: startVisitors, refresh: refreshVisitors } = sandboxPoll<readonly VisitorSummary[] | undefined>({
    host,
    everyMs: POLL_MS,
    initial: () => undefined,
    read: async (api) => (mayAnswer() ? api.sandbox.fetch(listQuery()) : []),
});
export { startVisitors, visitors };

/** What to call a visitor: the name Google signed or the one they typed, else a few letters that tell two apart. */
export const visitorName = ({ id, name, email }: Pick<VisitorSummary, `id` | `name` | `email`>): string =>
    name ?? email ?? t(`visitors.unnamed`, { mark: id.slice(id.lastIndexOf(`:`) + 1).slice(0, 4) });

const lineOf = ({ failed, waiting, writing, last }: VisitorSummary): Pick<ContactEntry, `line` | `tone`> => {
    if (writing) {
        return { line: t(`visitors.agentWrites`), tone: `link` };
    }
    if (failed && waiting) {
        return { line: t(`visitors.agentFailed`), tone: `danger` };
    }
    if (last === undefined) {
        return { line: undefined };
    }
    // Files alone say how many; a message with words of its own is known by them.
    const text = wordsOf({ text: last.text }) || t(`visitors.sentFiles`, { count: last.files ?? 1 }, last.files ?? 1);
    switch (last.from) {
        case `agent`:
            return { line: t(`visitors.agentSaid`, { text }) };
        case `person`:
            return { line: t(`visitors.youSaid`, { text }) };
        default:
            return { line: text };
    }
};

const entryOf = (visitor: VisitorSummary): ContactEntry => ({
    id: visitor.id,
    name: visitorName(visitor),
    ...lineOf(visitor),
    at: visitor.lastAt,
    waiting: visitor.unread,
    owed: visitor.waiting,
});

/** This extension's rows of the Contacts page, each opening `view` as its conversation. */
export const visitorSource = (view: string): ContactSource => ({
    view,
    label: t(`visitors.label`),
    contacts: () => visitors.value?.map(entryOf),
});

/* ONE VISITOR'S CONVERSATION AND WHAT CAN BE DONE WITH IT. */

export const routeOf = (id: string, verb?: string): string => `${VISITORS_ROUTE}/${encodeURIComponent(id)}${verb === undefined ? `` : `/${verb}`}`;

export const chatQuery = (id: string): HostQuery<VisitorChat> => ({
    queryKey: host().sandbox.key(`visitor-chats`, `chat`, id),
    queryFn: async () => VisitorChatSchema.parse(await host().backend.json(routeOf(id))),
    // Read each time it is opened: the browser keeps what it last drew across a reload, and a notification opens a chat for
    // the very message that copy lacks.
    staleTime: 0,
});

/** A press on one. Answers the chat as it then stands. */
export type VisitorPress =
    | { readonly verb: `read` | `take` | `hand` }
    | { readonly verb: `reply`; readonly text: string; readonly files?: readonly string[] | undefined; readonly answers?: number | undefined }
    | { readonly verb: `react`; readonly seq: number; readonly emoji: string; readonly on: boolean }
    | { readonly verb: `edit`; readonly seq: number; readonly text: string };
const post = (path: string, body: unknown): Promise<unknown> => host().backend.json(path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) });
export const pressOn = async (id: string, { verb, ...body }: VisitorPress): Promise<VisitorChat> => {
    const chat = VisitorChatSchema.parse(await post(routeOf(id, verb), body));
    // Its row says so with the press. The next read of the list waits its turn behind every other extension's, and one slow
    // one there left a chat counted unread for seconds beside itself, open (2026-12-31).
    visitors.value = visitors.value?.map((visitor) => (visitor.id === id ? chat : visitor));
    refreshVisitors();
    return chat;
};

// How often a visitor is asked about while their chat is on screen, and how long after the last word of it.
const LIVE_MS = 4_000;
const LIVE_FOR_MS = 15 * 60_000;
/** Whether the visitor is writing right now, which no file of theirs says. `lastAt`: when the chat was last written in. */
export const liveQuery = (id: string, lastAt: () => number): SandboxQuerySpec<boolean> => ({
    queryKey: host().sandbox.key(`visitor-chats`, `live`, id),
    queryFn: async () => VisitorLiveSchema.parse(await host().backend.json(routeOf(id, `live`))).writing,
    staleTime: 0,
    // allow(product-polling): a visitor's keystrokes are in the backend's memory and nowhere a push could come from.
    refetchInterval: () => (Date.now() - lastAt() < LIVE_FOR_MS ? LIVE_MS : false),
});
/** Said while an answer is being typed. Answers whether the visitor is at it too. */
export const sayWriting = async (id: string): Promise<boolean> => VisitorLiveSchema.parse(await post(routeOf(id, `writing`), {})).writing;

export const forget = async (id: string): Promise<void> => {
    await host().backend.json(routeOf(id), { method: `DELETE` });
    // Off the list with the press: nobody waits for the next read to see it gone.
    visitors.value = visitors.value?.filter((visitor) => visitor.id !== id);
};
