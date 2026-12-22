import { type ServiceStanding, serviceStanding } from "../access/service-standing.js";
import { join } from "node:path";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { isAwaitingDecision, type TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { isNeedId } from "@intentic/sandbox-contract/schemas/needs";
import {
    LINK_MAX_HOPS,
    type LinkAnswer,
    type LinkMessage,
    type LinkMessageReceipt,
    type LinkQuestion,
    type LinkTask,
    type LinkTaskStatus,
    LinkTermsSchema,
} from "@intentic/sandbox-contract/schemas/links";
import { legacyPathOf, page } from "@intentic/sandbox-contract/app-routes";
import { LINK_CONVERSATION_PREFIX, newConversationId, ROUTE_CONVERSATION_PREFIX } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { Logger } from "pino";
import type { ConversationActors } from "../conversations/actor/conversation-actors.js";
import { liveRunOf } from "../conversations/actor/conversation-holdings.js";
import { opt } from "../opt.js";
import type { Services } from "../composition.js";
import { fileStartWindow, type StartWindow, turnStartsDocument } from "../store/start-window.js";
import type { DomainEventMap } from "../seams/domain-events.js";
import type { TurnInput, TurnStarter } from "../seams/turn-starter.js";
import { spokenBy } from "../seams/turn-speaker.js";
import { callerLands } from "../auth/operator.js";
import { OPERATORS } from "../push/push-audience.js";
import { isUnstarted, type StoredLinkTask, type TaskBook, type TaskList, type TaskOrigin } from "./task-book.js";
import { linkTaskStatusMark, waitForLinkTaskStatus, wakeLinkTaskStatus } from "./link-task-status-wait.js";

// THE TAKING SIDE OF A HANDED-OVER TASK: a task another sandbox handed this one becomes a conversation here. It came from a
// contact (contacts/taking.ts), or from an older sandbox over a link (links.routes.ts) or routed as one of its people
// (person-task.routes.ts), and runs the same way whichever it was. Somebody else's words, never the owner's: it runs
// unattended, marked as carrying outside content, so the guard asks before what it would ask of any wake, and its turns are
// drawn as the origin's. Everything here answers for one origin's own conversations only.
// - A program's (a link, a sandbox's own contact) runs on the origin's terms, which this sandbox's owner wrote: no signed-in
//   account unless their role carries one, waiting for the owner first when they say so.
// - A person's (`TaskOrigin.person`: their own contact, or an older sandbox routing as them, 2026-11-24) is that person's
//   work, held to what they may do here. `owner` is them, so the conversation latches them among its people
//   (identity-latch.ts) and their credential reach and model accounts apply; it is fenced to their areas, and lands by
//   their own rule (auth/operator.ts callerLands). No role and no service: there is no program, only a person working in a
//   sandbox they are already in, so nothing waits for the owner either, and a card it raises waits for them. It is still
//   drawn as a program's words (`<sandbox> for <person>`): an agent wrote the task, not the person typing here.

// Every conversation a handed-over task opens is named so, which lets a turn's ending tell one from any other without
// reading a book. The prefixes themselves live with the ids (conversation-ids.ts).
export { LINK_CONVERSATION_PREFIX };
const handedOver = (conversationId: string): boolean =>
    conversationId.startsWith(LINK_CONVERSATION_PREFIX) || conversationId.startsWith(ROUTE_CONVERSATION_PREFIX);

// compat(daemon<1.437.0): a task with no `contact` (a link's, a route's), here and in every word below that tells the three apart.
// The first-turn ids, the allowance's key and the words of a task by where it came from.
const kindOf = (link: Pick<TaskOrigin, "person" | "contact">): "route" | "contact" | "link" =>
    link.person !== undefined ? "route" : link.contact === undefined ? "link" : "contact";

// What a task's turns are drawn as: a program holding a credential the owner minted, which is what a link is, or the
// contact that handed it over (2026-11-27), or the sandbox a person's work came from.
const speakerToken = (link: TaskOrigin): string =>
    link.person !== undefined ? `${link.label} for ${link.person.email}` : link.contact === undefined ? `${link.label} (linked sandbox)` : `${link.label} (contact)`;

// How long a status read may be held waiting for the task to move. It is woken by what moves the task (link-task-status-
// wait.ts), an owner's card answered here unparking the run included (noteLinkCardSettled); it no longer looks again on
// a clock (2026-10-20 a look every five seconds, before that every second).
export const STATUS_WAIT_MAX_S = 30;

export interface LinkTaskDeps {
    // Where the origin's tasks are filed (task-book.ts): the contacts', the links' or the routes'.
    readonly links: TaskBook;
    readonly turns: Pick<TurnStarter, "say" | "reply" | "stop">;
    readonly conversations: Pick<ConversationActors, "holdings">;
    // Where each link's started turns are booked against its hourly allowance: on disk, so a restart hands out no fresh hour.
    readonly starts: StartWindow;
    readonly notify: (notification: PushNotification) => void;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly now?: () => number;
    // Whether the service a link's tasks run as may still act (access/service-standing.ts); absent in a composition with
    // no services, where a link naming one is refused.
    readonly standing?: (service: string) => Promise<ServiceStanding>;
}

export type LinkServices = Pick<Services, "turns" | "conversations" | "pushSender" | "logger" | "config"> &
    Partial<Pick<Services, "services" | "accessProfiles" | "members" | "ownerEmail">>;

/** What handed-over tasks run on, read off the daemon's services, over the book they are filed in. */
export const linkTaskDepsOf = (services: LinkServices, links: TaskBook): LinkTaskDeps => ({
    links,
    turns: services.turns,
    conversations: services.conversations,
    starts: fileStartWindow(join(services.config.historyRoot, turnStartsDocument.path)),
    // A held task waits on whoever can allow it: the sandbox's owner and maintainers.
    notify: (notification) => void services.pushSender.notifyIfAway(notification, OPERATORS),
    logger: services.logger,
    ...opt("standing", standingOf(services)),
});

// A person's tasks' terms: a link's default allowance, since the person sets no terms of their own, and nobody to allow them.
export const PERSON_TERMS = LinkTermsSchema.parse({ approve: false });

// The standing check off the daemon's services, when it has everything the check reads.
const standingOf = (services: LinkServices): ((service: string) => Promise<ServiceStanding>) | undefined => {
    const { services: stored, accessProfiles, members, ownerEmail } = services;
    if (stored === undefined || accessProfiles === undefined || members === undefined || ownerEmail === undefined) {
        return undefined;
    }
    return (service) => serviceStanding({ services: stored, accessProfiles, members, ownerEmail }, service);
};

// Whether a link's tasks may act now: the fence their conversation is born inside when they run as a service, or why
// they cannot (its steward left, it or its profile is gone), said to the asking sandbox rather than run on nothing.
const linkStanding = async (deps: LinkTaskDeps, link: TaskOrigin): Promise<{ readonly areas?: readonly string[] } | { readonly refused: string }> => {
    const service = link.terms.runAs;
    if (service === undefined) {
        return {};
    }
    const standing = deps.standing === undefined ? undefined : await deps.standing(service);
    if (standing === undefined) {
        return { refused: `It runs as the bot "${service}", which this sandbox cannot check.` };
    }
    return standing.ok ? opt("areas", standing.areas) : { refused: standing.reason };
};

// A refusal, with the status the link door answers it with: a task that cannot go (400), no such task of this link (404),
// one that cannot be acted on now (409), or a link past its hourly allowance (429).
export interface LinkRefusal {
    readonly refused: 400 | 404 | 409 | 429;
    readonly message: string;
}

const refusal = (refused: LinkRefusal["refused"], message: string): LinkRefusal => ({ refused, message });

// What a task whose origin is no longer let in reads.
export const NO_ORIGIN = refusal(409, "This sandbox no longer takes tasks from yours.");

// What a link whose terms take no tasks says to one: it was minted for reading records or operating only.
const NO_TASKS = "This link takes no tasks: its owner allowed it only to read records or operate. They can turn tasks on in its terms.";

const nowOf = (deps: Pick<LinkTaskDeps, "now">): number => (deps.now ?? Date.now)();

// True, and booked, when the origin may start one more turn this hour: each keeps an allowance of its own. A route's id says
// what it is (person-tasks-store.ts routeOriginId).
const spendTurn = (deps: LinkTaskDeps, link: TaskOrigin): Promise<boolean> => {
    const key = link.contact !== undefined ? `contact:${link.id}` : link.person !== undefined ? link.id : `link:${link.id}`;
    return deps.starts.spend(key, link.terms.turnsPerHour, nowOf(deps));
};

const overAllowance = (link: TaskOrigin): LinkRefusal =>
    refusal(
        429,
        link.person !== undefined
            ? `"${link.label}" has started ${link.terms.turnsPerHour} turns here for ${link.person.email} in the last hour, which is all a person's handed-over tasks get. Wait, or do the work here by hand.`
            : link.contact === undefined
              ? `The link has started ${link.terms.turnsPerHour} turns here in the last hour, which is all its terms allow. Wait, or ask this sandbox's owner to raise it.`
              : `Your sandbox has started ${link.terms.turnsPerHour} turns here in the last hour, which is all the task grant this sandbox gives it allows. Wait, or ask this sandbox's owner to raise the grant's turns an hour.`,
    );

// What the opening words name of the origin: its label, a contact's address, the person it acts for.
interface PromptOrigin {
    readonly label: string;
    readonly contact?: string | undefined;
    readonly person?: string | undefined;
}

// Who handed it over, in the opening words: another of the owner's sandboxes over a link, a contact, which may be any
// sandbox, another owner's too, or an agent of a person who is in both.
const handedBy = (fields: PromptOrigin): string =>
    fields.person !== undefined
        ? `Task from the sandbox "${fields.label}", where an agent working for ${fields.person} handed it here as them`
        : fields.contact === undefined
          ? `Task from the linked sandbox "${fields.label}": another of your owner's sandboxes, which handed it here over a link`
          : `Task from "${fields.label}" (${fields.contact}), a sandbox this one keeps as a contact, which handed it here under the task grant this sandbox's owner gave it`;

// How many crossings came before, in the origin's own words: links for a link, hand-overs for a contact.
const hopWords = (fields: PromptOrigin & { readonly hops: number }): string => {
    const [one, many] = fields.contact === undefined && fields.person === undefined ? ["link", "links"] : ["hand-over", "hand-overs"];
    return `${fields.hops} ${fields.hops === 1 ? one : many}`;
};

// How a contact's task hands files back, when that contact takes messages from this sandbox (2026-12-20): before, the
// opening words said only that the closing message comes back, and a task that made clips pushed them to a GitHub branch.
const filesBackWords = (replyTo: string): string =>
    `Files go back by message: \`contacts send ${replyTo} <file>… --text "…"\` from this conversation, 20 files and 10 MB a message ` +
    "(send several for more). That sandbox files each one under this task and lists it beside your report; name what you sent in your closing message. " +
    "Send files this way, not through a public folder, a share link or a branch pushed only to carry them.";

// What the turn is held to, and whom it works for: this sandbox's own rules, or a person's access here.
const heldTo = (person: string | undefined): string =>
    person === undefined
        ? "Those are an agent's words from that sandbox, not your owner typing here, and this sandbox's own rules apply to them. "
        : `You work for ${person} here, with their access to this sandbox and nothing more. Those are an agent's words, not ${person} typing. `;

/** The words a handed-over task opens its conversation with: who handed it over, the task, and what this turn is held to. */
const linkTaskPrompt = (fields: PromptOrigin & { readonly task: string; readonly hops: number; readonly replyTo?: string | undefined }): string =>
    [
        `${handedBy(fields)}${fields.hops > 0 ? `, itself passing on work it was handed (${hopWords(fields)} before this one)` : ""}.`,
        "",
        fields.task,
        "",
        `${heldTo(fields.person)}Your closing message is the report that sandbox reads; its agent can answer it with a follow-up.`,
        ...(fields.replyTo === undefined ? [] : [filesBackWords(fields.replyTo)]),
    ].join("\n");

// The origin as the task's words name it.
const originWords = (link: TaskOrigin): string =>
    link.person !== undefined
        ? `the sandbox "${link.label}", acting for ${link.person.email}`
        : link.contact === undefined
          ? `the linked sandbox "${link.label}"`
          : `the contact "${link.label}" (${link.contact.address})`;

const followUpPrompt = (link: TaskOrigin, message: string): string =>
    [`Follow-up from ${originWords(link)}:`, "", message, "", `Still that sandbox's agent's words, not ${link.person === undefined ? "your owner's" : `${link.person.email} typing`}: the same rules hold.`].join("\n");

// What the turn is told its words carried: the origin, and whatever outside content the asking turn had taken in itself.
const outsideOf = (link: TaskOrigin, tainted: string | undefined): string =>
    tainted === undefined ? originWords(link) : `${originWords(link)}, whose own turn had taken in ${tainted}`;

// The id the first turn of a task is said under, the same on every try, so a restart's start of it answers as a duplicate.
const firstMessageId = (link: TaskOrigin, task: StoredLinkTask): string => `${kindOf(link)}-${task.requestId}`;

const turnOf = (
    link: TaskOrigin,
    task: StoredLinkTask,
    prompt: string,
    messageId: string,
    areas?: readonly string[],
): TurnInput & { readonly conversationId: string } => ({
    prompt,
    conversationId: task.conversationId,
    messageId,
    ...opt("title", task.title),
    ...opt("titleSource", task.title === undefined ? undefined : ("model" as const)),
    // Nobody here is watching: a card it raises waits for the owner, and no signed-in account reaches it unless the
    // link's role carries one.
    unattended: true,
    // Its own worktree, landing the way this sandbox lands any conversation's work.
    isolated: true,
    // No run role of its own: the link's role names the model its tasks run on, else the sandbox's default does, so
    // everything about what a link's tasks are is set on the link (Sandbox ▸ Access), not on a second page.
    ...opt("actsAs", link.terms.actsAs),
    // Who it acts for: the link's service, its steward held to its profile, inside the fence they make together.
    ...opt("runAs", link.terms.runAs),
    ...opt("areas", areas),
    ...spokenBy({ kind: "program", token: speakerToken(link) }),
    // After the speaker's spread, which derives no owner for a program: this is what makes it the person's.
    ...ownedBy(link.person),
});

// A person's task: theirs, inside their areas, landing by itself only for one who may land here.
const ownedBy = (person: TaskOrigin["person"]): Partial<Pick<TurnInput, "owner" | "areas" | "conversationAutoLand">> =>
    person === undefined
        ? {}
        : { owner: { email: person.email, ...opt("name", person.name) }, ...opt("areas", person.areas), ...opt("conversationAutoLand", callerLands(person) ? undefined : false) };

// The card a live run is parked on, newest first: a question the asking agent may answer, or anything else, a gate's own
// question among it, which is this sandbox's owner's.
const parkedOf = (rows: readonly TranscriptRow[], waitsFor: string): { readonly question?: LinkQuestion; readonly waitingOn?: string } | undefined => {
    for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (row === undefined) {
            continue;
        }
        if (row.question?.status === "pending" && !isNeedId(row.question.requestId)) {
            return { question: { requestId: row.question.requestId, questions: row.question.questions } };
        }
        if (isAwaitingDecision(row)) {
            return { waitingOn: `a card only ${waitsFor} may answer (a permission, a plan, a sign-in or a payment); it waits for them` };
        }
    }
    return undefined;
};

/** Who answers a card of a task's that is not a plain question: this sandbox's owner, or the person it acts for. */
export const waitsForOf = (person: string | undefined): string => (person === undefined ? "this sandbox's owner" : `${person}, who is in this sandbox`);

/** Where a task stands, its stored state joined with what its live run is parked on; `waitsFor` as waitsForOf says it. */
export const statusOf = (deps: Pick<LinkTaskDeps, "conversations">, task: StoredLinkTask, waitsFor = waitsForOf(undefined)): LinkTaskStatus => {
    const live = task.state === "running" ? liveRunOf(deps.conversations, task.conversationId) : undefined;
    const parked = live === undefined ? undefined : parkedOf(live.rows, waitsFor);
    // Four per stored move, so a parking or an unparking, which writes nothing, still moves the version a poll waits on.
    const liveBit = parked?.question !== undefined ? 1 : parked === undefined ? 0 : 2;
    return {
        conversationId: task.conversationId,
        state: parked === undefined ? task.state : "blocked",
        ...opt("title", task.title),
        ...opt("report", task.report),
        ...opt("question", parked?.question),
        ...opt("waitingOn", parked?.waitingOn),
        ...opt("error", task.error),
        version: task.version * 4 + liveBit,
        updatedAt: task.updatedAt,
    };
};

// Says the task's words into its conversation, starting the turn; a refusal from the turn port fails the task.
const startTurn = async (deps: LinkTaskDeps, link: TaskOrigin, task: StoredLinkTask, words: string): Promise<StoredLinkTask | undefined> => {
    const standing = await linkStanding(deps, link);
    if ("refused" in standing) {
        deps.logger.warn({ link: link.id, conversation: task.conversationId, why: standing.refused }, "link: a task's service cannot act");
        return deps.links.moveTask(link.id, task.conversationId, { state: "failed", error: standing.refused, forgetTask: true }, nowOf(deps));
    }
    const said = await deps.turns.say({
        turn: turnOf(
            link,
            task,
            linkTaskPrompt({ label: link.label, task: words, hops: task.hops, contact: link.contact?.address, replyTo: link.contact?.replyTo, person: link.person?.email }),
            firstMessageId(link, task),
            standing.areas,
        ),
        voice: "agent",
        outside: outsideOf(link, task.tainted),
    });
    if ("why" in said || "invalid" in said) {
        const why = "why" in said ? said.why : `it names ${said.invalid}, which is outside this sandbox's workspace`;
        deps.logger.warn({ link: link.id, conversation: task.conversationId, why }, "link: a task's turn could not start");
        return deps.links.moveTask(link.id, task.conversationId, { state: "failed", error: `It could not start here: ${why}.`, forgetTask: true }, nowOf(deps));
    }
    deps.logger.info({ link: link.id, conversation: task.conversationId, delivered: said.delivered }, "link: a task started");
    return deps.links.moveTask(link.id, task.conversationId, { state: "running", forgetTask: true }, nowOf(deps));
};

// Where a held task's Allow and Decline are: on the Messages page, the contact it came from, or the older sandbox's link
// under Older sandboxes (`link:<id>`, 2026-12-19; Access ▸ Programs before). Written as every notification writes a page
// of the sandbox, which the sender places in this one (push/push.ts `placedIn`), and as the editor's router still takes
// from an older daemon (pageRoutes.ts `formerMessages`).
const allowedAt = (link: TaskOrigin): string =>
    legacyPathOf(page.sandboxSettings(`messages`, { query: { section: `contacts`, open: link.contact === undefined ? `link:${link.id}` : link.id } }));

const heldNotice = (link: TaskOrigin, task: StoredLinkTask, words: string): PushNotification => ({
    title: `${link.label} asks to run a task here`,
    body: (task.title ?? words).replace(/\s+/g, " ").trim().slice(0, 120),
    url: allowedAt(link),
    tag: firstMessageId(link, task),
    requireInteraction: true,
});

/** A new task from an origin: filed, then held for the owner or started, as its terms say. */
export const askTask = async (deps: LinkTaskDeps, link: TaskOrigin, asked: LinkTask): Promise<LinkTaskStatus | LinkRefusal> => {
    // A link that takes no work is refused before anything is filed, so it never opens a conversation.
    if (!link.terms.tasks) {
        return refusal(409, NO_TASKS);
    }
    const earlier = await deps.links.task(link.id, { requestId: asked.requestId });
    const waitsFor = waitsForOf(link.person?.email);
    if (earlier !== undefined) {
        return statusOf(deps, earlier, waitsFor);
    }
    // Refused before anything is filed or spent: a task that has crossed this many links is going round in a circle.
    if (asked.hops >= LINK_MAX_HOPS) {
        return refusal(
            409,
            `This task has already been handed on ${asked.hops} times, and a sandbox takes none past ${LINK_MAX_HOPS}: do the work where it is, or hand it back to a person.`,
        );
    }
    const held = link.terms.approve;
    // A held task spends its turn when the owner lets it go, not while it waits.
    if (!held && !(await spendTurn(deps, link))) {
        return overAllowance(link);
    }
    const filed = await deps.links.addTask(
        link,
        {
            requestId: asked.requestId,
            conversationId: `${link.person === undefined ? LINK_CONVERSATION_PREFIX : ROUTE_CONVERSATION_PREFIX}${newConversationId()}`,
            title: asked.title,
            task: asked.task,
            hops: asked.hops,
            tainted: asked.tainted,
            fromConversation: asked.from?.conversation,
            held,
        },
        nowOf(deps),
    );
    if (filed === undefined) {
        return refusal(404, `${link.contact === undefined ? "This link was revoked" : "This sandbox removed your contact"} while the task was being filed: nothing will run.`);
    }
    if (held) {
        deps.notify(heldNotice(link, filed, asked.task));
        return statusOf(deps, filed);
    }
    return statusOf(deps, (await startTurn(deps, link, filed, asked.task)) ?? filed, waitsFor);
};

/** The owner's answer to a task that waited for them: started, or declined. */
export const decideTask = async (
    deps: LinkTaskDeps,
    link: TaskOrigin,
    requestId: string,
    approve: boolean,
): Promise<StoredLinkTask | LinkRefusal> => {
    const task = await deps.links.task(link.id, { requestId });
    if (task === undefined) {
        return refusal(404, "No such task waits on this link.");
    }
    if (task.state !== "held") {
        return refusal(409, "That task is no longer waiting: it was already answered, or stopped by the sandbox that asked.");
    }
    if (!approve) {
        return (await deps.links.moveTask(link.id, task.conversationId, { state: "declined", forgetTask: true }, nowOf(deps))) ?? task;
    }
    // Spent now, as it starts; past the allowance it stays waiting, so the owner can try again within the hour.
    if (!(await spendTurn(deps, link))) {
        return overAllowance(link);
    }
    return (await startTurn(deps, link, task, task.task ?? "")) ?? task;
};

/** Follow-up words for a task: said into its running turn, or opening the next one. */
export const messageTask = async (
    deps: LinkTaskDeps,
    link: TaskOrigin,
    task: StoredLinkTask,
    message: LinkMessage,
): Promise<LinkMessageReceipt | LinkRefusal> => {
    if (!link.terms.tasks) {
        return refusal(409, NO_TASKS);
    }
    if (task.state === "held") {
        return refusal(409, "It has not started: this sandbox's owner has not allowed it yet. Wait for that, then send again.");
    }
    if (task.state === "declined") {
        return refusal(409, "This sandbox's owner declined the task, so nothing of it runs here. Ask a person instead.");
    }
    const standing = await linkStanding(deps, link);
    if ("refused" in standing) {
        return refusal(409, standing.refused);
    }
    // Words into a turn already running cost nothing; only a turn they would start is counted against the allowance.
    const live = liveRunOf(deps.conversations, task.conversationId) !== undefined;
    if (!live && !(await spendTurn(deps, link))) {
        return overAllowance(link);
    }
    const said = await deps.turns.say({
        turn: turnOf(link, task, followUpPrompt(link, message.message), message.messageId ?? `${firstMessageId(link, task)}-${nowOf(deps).toString(36)}`),
        voice: "agent",
        outside: outsideOf(link, message.tainted ?? task.tainted),
    });
    if ("why" in said) {
        return refusal(409, `It could not take words now: ${said.why}`);
    }
    if ("invalid" in said) {
        return refusal(400, `The message names ${said.invalid}, which is outside this sandbox's workspace.`);
    }
    if (task.state !== "running") {
        await deps.links.moveTask(link.id, task.conversationId, { state: "running", error: undefined }, nowOf(deps));
    }
    return { delivered: said.delivered };
};

/** Picks for the question the task is parked on; a permission, a plan or anything else stays the owner's. */
export const answerTask = async (deps: Pick<LinkTaskDeps, "conversations" | "turns">, task: StoredLinkTask, answer: LinkAnswer): Promise<LinkRefusal | undefined> => {
    const status = statusOf(deps, task);
    if (status.question?.requestId !== answer.requestId) {
        return refusal(
            409,
            status.state === "blocked"
                ? "It is waiting on a card only this sandbox's owner may answer, not on a question for you."
                : "It is not waiting on that question any more.",
        );
    }
    const reply: AgentReply = { kind: "question", requestId: answer.requestId, answers: answer.answers };
    const settled = await deps.turns.reply(reply);
    if (settled === "settled") {
        // The run unparks without a stored move; a status read held on the question hears it now (2026-10-20).
        wakeLinkTaskStatus(task.conversationId);
        return undefined;
    }
    return refusal(409, settled === "missing" ? "That question already settled." : `That question is not yours to answer: ${settled.refused}`);
};

/** Stops the task: its running turn, or, for one still waiting on the owner, the wait. */
export const stopTask = async (deps: LinkTaskDeps, link: Pick<TaskOrigin, "id">, task: StoredLinkTask): Promise<StoredLinkTask> => {
    if (task.state === "running") {
        await deps.turns.stop({ conversationId: task.conversationId, live: true });
    }
    if (task.state === "running" || task.state === "held") {
        return (await deps.links.moveTask(link.id, task.conversationId, { state: "stopped", forgetTask: true }, nowOf(deps))) ?? task;
    }
    return task;
};

/** Holds a status read until the task moves past `after`, or the wait runs out, or the caller goes away. */
export const statusAfter = async (
    deps: Pick<LinkTaskDeps, "links" | "conversations" | "now">,
    origin: { readonly id: string; readonly waitsFor?: string },
    conversationId: string,
    { after, waitS }: { readonly after?: number | undefined; readonly waitS: number },
    signal: AbortSignal,
): Promise<LinkTaskStatus | undefined> => {
    const deadline = nowOf(deps) + Math.min(Math.max(waitS, 0), STATUS_WAIT_MAX_S) * 1_000;
    for (;;) {
        const mark = linkTaskStatusMark(conversationId);
        const task = await deps.links.task(origin.id, { conversationId });
        if (task === undefined) {
            return undefined;
        }
        const status = statusOf(deps, task, origin.waitsFor);
        if (after === undefined || status.version !== after || nowOf(deps) >= deadline || signal.aborted) {
            return status;
        }
        await waitForLinkTaskStatus(conversationId, mark, signal, deadline);
    }
};

/**
 * At boot: every task filed to run whose first turn was never said (the daemon stopped between filing it and starting it)
 * is started now, from the words it still holds, under its origin as it is by now: one no longer let in fails with the
 * reason, which the asking side reads. Its turn was booked against the allowance when it was filed, so nothing is spent
 * again. Said under the same message id as the first try, so one whose turn did start before the stop answers as a
 * duplicate and runs once; one the turn port refuses now fails with the reason too.
 */
export const startUnstartedTasks = async (deps: LinkTaskDeps, originOf: (list: TaskList) => Promise<TaskOrigin | LinkRefusal>): Promise<number> => {
    let started = 0;
    for (const list of await deps.links.lists()) {
        const unstarted = list.tasks.filter(isUnstarted);
        const origin = unstarted.length === 0 ? undefined : await originOf(list);
        for (const task of unstarted) {
            if (origin === undefined || "refused" in origin) {
                await deps.links.moveTask(list.id, task.conversationId, { state: "failed", error: `It could not start here: ${origin?.message ?? ""}`, forgetTask: true }, nowOf(deps));
                continue;
            }
            await startTurn(deps, origin, task, task.task ?? "");
            started += 1;
        }
    }
    if (started > 0) {
        deps.logger.info({ tasks: started }, "link: tasks filed before a restart were started");
    }
    return started;
};

/** A handed-over task's run parked on a card: its status turns `blocked` without a stored move, so held reads are nudged. */
export const noteLinkTurnAwaiting = ({ conversationId }: DomainEventMap["turn.awaiting"]): void => {
    if (handedOver(conversationId)) {
        wakeLinkTaskStatus(conversationId);
    }
};

/**
 * A card on a handed-over task's conversation settled, however (its owner's answer, a standing yes, an abort): the run unparks
 * without a stored move. Its status reads the run's rows, which show the card settled once the run folds the card's
 * `resolved` frame, a moment after this; held reads and pushed contacts are nudged then, and at once for a run gone.
 */
export const noteLinkCardSettled = (
    conversations: Pick<ConversationActors, "holdings">,
    { conversationId, requestId }: DomainEventMap["card.settled"],
): void => {
    if (!handedOver(conversationId)) {
        return;
    }
    const run = liveRunOf(conversations, conversationId);
    if (run === undefined) {
        wakeLinkTaskStatus(conversationId);
        return;
    }
    void (async () => {
        for await (const frame of run.frames()) {
            if (frame.kind === "resolved" && frame.requestId === requestId) {
                break;
            }
        }
    })()
        // allow(silent-catch): the frames end with the run either way, and the nudge below is what this was for.
        .catch(() => undefined)
        .finally(() => wakeLinkTaskStatus(conversationId));
};

/**
 * What a task's failed turn tells the asking sandbox: the failure, and, when this sandbox booked a re-run of that same
 * turn (a spent allowance, an outage), that it runs again by itself, so the asking agent neither hands the task over again
 * nor gives it up. Its status follows when the re-run starts, and its report when that ends; the asking side takes a newer
 * status after a settled one (contact-children.ts heardUpdate). Undefined for a turn that did not fail.
 */
const taskFailureWords = (settled: Pick<DomainEventMap["run.settled"], "failure" | "rerun">): string | undefined => {
    if (settled.failure === undefined || settled.rerun === undefined) {
        return settled.failure;
    }
    const when = settled.rerun.at === undefined ? "shortly" : `at ${new Date(settled.rerun.at * 1000).toISOString().slice(11, 16)} UTC`;
    return `${settled.failure} This sandbox runs the same turn again by itself ${when}: its status follows, and its report when it ends. Do not hand the task over again meanwhile.`;
};

/** A turn of a handed-over task's ended: its closing message becomes the report the asking sandbox reads. */
export const noteLinkTurnSettled = async (deps: Pick<LinkTaskDeps, "links" | "logger" | "now">, settled: DomainEventMap["run.settled"]): Promise<void> => {
    if (!handedOver(settled.conversationId)) {
        return;
    }
    const owned = await deps.links.ownerOf(settled.conversationId);
    if (owned === undefined) {
        return;
    }
    // A task its asker stopped stays stopped; the words its turn closed on are still its report.
    const state = owned.task.state === "stopped" ? "stopped" : settled.failure === undefined ? "finished" : "failed";
    await deps.links.moveTask(
        owned.id,
        settled.conversationId,
        { state, report: settled.closing, ...opt("error", taskFailureWords(settled)) },
        (deps.now ?? Date.now)(),
    );
};

/** Its conversation started another turn by some other door (a person typing in it, a re-run): running again. */
export const noteLinkTurnStarted = async (deps: Pick<LinkTaskDeps, "links" | "now">, started: DomainEventMap["run.started"]): Promise<void> => {
    if (!handedOver(started.conversationId)) {
        return;
    }
    const owned = await deps.links.ownerOf(started.conversationId);
    if (owned === undefined || owned.task.state === "running" || owned.task.state === "held" || owned.task.state === "declined") {
        return;
    }
    await deps.links.moveTask(owned.id, started.conversationId, { state: "running" }, (deps.now ?? Date.now)());
};
