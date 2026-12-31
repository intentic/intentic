import { randomUUID } from "node:crypto";
import type { Problem } from "@intentic/extension-api";
import { type InputParameter, posthogFinding } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { owedOf } from "../../owed.js";
import type { Finding } from "../../wire.js";
import { type BriefContext, briefOf, impactWords, nudgeOf, titleOf } from "./brief.js";
import { POSTHOG_PROVIDER } from "../daemon.js";
import type { Transition } from "./poller.js";
import { fixBase } from "./snapshot.js";

/* WHAT THE SANDBOX IS TOLD OF A FINDING TO PUT AN AGENT ON IT (`api.problems`), whoever asks for it. Which attempt a press
   opens or continues, and how many agents start without a press, are the sandbox's; which findings may start one, and the
   words, are this extension's.

   AN AGENT ON A FINDING WITHOUT A PRESS (2026-12-21). Until then an error, a firing alert or a failed health check sat in
   the Inbox at "nobody is on it" until somebody pressed Fix with agent, though the press was all it asked for. The sandbox
   now starts it for the findings a fix is owed on and no agent was ever on. Never an Inbox report: starting on one claims
   it in PostHog, and nothing writes to PostHog by itself. A report keeps its press, and an automation on this extension's
   listener can still take it. */

// The job its agents run as (`contributes.modelRoles`). Its id is from when PostHog had an extension of its own: the
// owner's choice of model is kept under it.
export const PRODUCT_FIX = `product-health-fix`;

/** Whether a finding is one an agent may start on without a press: a fix nobody is on is owed (owed.ts, so nothing
 *  snoozed, no owner's step, no decision or advice), the press is on offer, and it is not an Inbox report. */
export const startsUnasked = (finding: Finding, now: number): boolean =>
    finding.source !== `report` && finding.actions.includes(`fix`) && owedOf(finding, now) === `unowned`;

// PostHog's project key is public, so anybody can send it a made-up error: the finding is what an agent can flag, its sender
// being nobody PostHog names.
export const cameInAs = (finding: Finding): InputParameter[] => [posthogFinding({ id: finding.id, shown: titleOf(finding) })];

/** A finding as its agent is handed it, always marked as carrying outside words: part of every brief came from users'
 *  browsers. */
export const problemOf = (finding: Finding, ctx: BriefContext): Problem => ({
    id: fixBase(finding.id),
    title: titleOf(finding),
    brief: briefOf(finding, ctx),
    nudge: nudgeOf(finding, ctx.step),
    outside: `PostHog`,
    parameters: cameInAs(finding),
    url: finding.link,
});

/** The message that wakes whichever automation listens on what PostHog found, through this extension's own listener source
 *  (`posthog`): the sandbox's scheduler decides, not this backend. The brief rides in `extra`, with what came from outside
 *  under `untrusted`; one thread per finding, so its later turns continue one conversation. */
export const wakeMessageOf = (finding: Finding, transition: Transition, ctx: BriefContext): ListenerMessage => ({
    provider: POSTHOG_PROVIDER,
    type: transition,
    id: randomUUID(),
    // The connection, as the automation's channel filter names it.
    channelId: finding.connection,
    thread: finding.id,
    author: { id: finding.connection, name: `PostHog` },
    content: finding.title,
    timestamp: new Date(ctx.now).toISOString(),
    parameters: cameInAs(finding),
    item: { id: finding.id, ...(finding.link === undefined ? {} : { url: finding.link }) },
    extra: {
        findingId: finding.id,
        kind: finding.source,
        severity: finding.severity,
        lane: finding.lane,
        link: finding.link ?? ``,
        impact: impactWords(finding.impact) ?? ``,
        since: finding.since === undefined ? `` : new Date(finding.since).toISOString(),
        code: finding.code.map((link) => `${link.repo}/${link.path}${link.line === undefined ? `` : `:${link.line}`}`),
        // What came from users' browsers and devices, or a project-supplied value; the brief fences the same text.
        untrusted: { title: finding.title, ...finding.untrusted },
        brief: briefOf(finding, ctx),
    },
});
