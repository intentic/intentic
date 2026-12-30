import { randomUUID } from "node:crypto";
import type { Problem } from "@intentic/extension-api";
import { distinctParameters, sameParameter } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { agentAsked } from "../owed.js";
import { type Item, refOf } from "../wire.js";
import { type BriefContext, briefOf, hostName, nudgeOf, titleOf, wordsOf } from "./brief.js";
import type { ForgeItem } from "./daemon.js";
import { fixBase } from "./snapshot.js";

/* WHAT THE SANDBOX IS TOLD OF AN ITEM TO PUT AN AGENT ON IT (`api.problems`): Fix with agent on an issue, Review with agent
   on a pull request, whoever asks for it. Which attempt a press opens or continues, and how many agents start without a
   press, are the sandbox's; which items may start one, and the words, are this extension's.

   AN AGENT ON AN ITEM WITHOUT A PRESS (2026-12-21). Until then every item waited for somebody to press Fix or Review with
   agent, however plainly the press was the next move: a bump pull request whose checks failed sat in the Inbox at "Checks
   fail · Review with agent" for five hours. The sandbox now starts it for the items the press is asked for and no agent was
   ever on. And only for an item whose author could already write to the repository: whoever opens an issue or a pull
   request writes part of the brief, and an agent that starts by itself on anybody's words is a way to spend the owner's
   allowance from outside. A stranger's item keeps waiting for a person's press, or for an automation on this extension's
   listener, which the owner's floor for strangers holds. What the agent does is the press's own turn: an issue's fix waits
   on its branch for review, a pull request's review reports to the owner, and nothing is written on the forge. A batch of
   security alerts is about the default branch, which only writers push to, so it starts too, and its agent dismisses there
   what is not real (alert-brief.ts); it is cut at most once a day a repository and kind, and malware at once (alerts.ts).
   What waits for the next batch starts nobody. */

// The job its agents run as, this extension's own (`contributes.modelRoles`).
export const FORGE_FIX = `forge-fix`;

// The provider this extension's listener fires on.
const FORGE_PROVIDER = `forge`;

// GitHub's word for an author who can push to the repository: its owner, a member of its organisation, a collaborator.
// GitLab's lists carry none, so there only the connected account's own items start unasked.
const WRITERS: ReadonlySet<string> = new Set([`OWNER`, `MEMBER`, `COLLABORATOR`]);

/** Whether an item is one an agent may start on without a press: the press is the item's next move, no agent was ever
 *  joined to it (a press's, or an automation's wake), and its author can already write to the repository. */
export const startsUnasked = (item: Item): boolean =>
    item.agent === undefined && agentAsked(item) && (item.own || item.alerts !== undefined || WRITERS.has(item.association ?? ``));

/** Whether it cannot wait for the night's batch: a pull request, which somebody waits on, and malware. An issue and the
 *  day's vulnerable packages and code scanning alerts can. */
export const urgent = (item: Item): boolean => item.kind === `pull` || item.kind === `malware`;

// Who brought it, and the others whose words its agent is given: an agent that meets abuse flags one of these, and the
// sandbox then starts none on what comes in as it.
const cameInAs = (item: Item, detail: ForgeItem | undefined): Pick<Problem, `parameters` | `others`> => {
    const parameters = item.parameters ?? [];
    const others = distinctParameters((detail?.comments ?? []).flatMap((comment) => comment.parameters ?? [])).filter((other) => !parameters.some((one) => sameParameter(one, other)));
    return { parameters, ...(others.length === 0 ? {} : { others }) };
};

/** An item as its agent is handed it, `detail` being the item whole, as the forge holds it now. Always marked as carrying
 *  outside words: whoever can open an issue wrote part of the brief. */
export const problemOf = (item: Item, detail: ForgeItem | undefined, ctx: BriefContext): Problem => ({
    id: fixBase(item.id),
    title: titleOf(item),
    brief: briefOf(item, detail, ctx),
    nudge: nudgeOf(item),
    outside: hostName(item),
    ...cameInAs(item, detail),
    url: item.url,
});

export type Transition = `issue_new` | `pull_new` | `checks_failing`;

/** The message that wakes whichever automation listens on a new issue, a new pull request or a pull request's checks
 *  failing, through this extension's own listener source (`forge`): the sandbox's scheduler decides, not this backend. The
 *  brief rides in `extra`, with what somebody else wrote under `untrusted`; one thread per item, so its later turns
 *  continue one conversation. */
export const wakeMessageOf = (item: Item, transition: Transition, detail: ForgeItem | undefined, ctx: BriefContext): ListenerMessage => ({
    provider: FORGE_PROVIDER,
    type: transition,
    id: randomUUID(),
    // The repository, as the automation's channel filter names it.
    channelId: item.repo,
    thread: item.id,
    author: { id: item.author ?? item.host, name: item.author ?? item.host },
    content: `${refOf(item)} ${item.title}`,
    timestamp: new Date(ctx.now).toISOString(),
    // Said even where it is empty: an item whose author's account is gone came from nobody, not from the host above.
    ...cameInAs(item, detail),
    item: { id: item.id, url: item.url },
    extra: {
        itemId: item.id,
        repo: item.repo,
        project: item.project,
        host: item.host,
        kind: item.kind,
        number: item.number,
        url: item.url,
        // What somebody other than the connected account wrote; the brief fences the same text.
        untrusted: wordsOf(item, detail, ctx.login).outside,
        brief: briefOf(item, detail, ctx),
    },
});
