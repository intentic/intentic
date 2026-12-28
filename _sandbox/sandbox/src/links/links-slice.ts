import { join } from "node:path";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { AgentTool } from "../agent/tools/agent-tools.js";
import type { TurnLease } from "../agent/tools/turn-mounts.js";
import type { Logger } from "pino";
import type { CompositionCore, Services } from "../composition.js";
import { conversationProfile } from "../conversations/registry/agents-store.js";
import { defineSlice } from "../seams/slice.js";
import { createLinkedChildren, type LinkedChildren } from "./linked-children.js";
import { linkedChildrenDocument } from "./linked-children-store.js";
import type { TaskBook } from "./task-book.js";
import { personRoutesOf } from "./person-routes.js";
import { type ContactWords, contactWordsOf } from "./contact-words.js";
import { askerDepsOf } from "../s2s/s2s-wiring.js";
import { contactSendsOf, type ContactSendsHub } from "../s2s/tasks/asking.js";
import { contactMountsOf } from "../s2s/contacts/contact-mounts.js";
import { contactTasksDocument, fileContactTasks } from "./contacts/contact-tasks-store.js";
import { supervisorFor } from "../agent/subagents/children.js";
import { sdkServerDoor } from "../runtimes/daemon-tools/sdk-door.js";

// WORK BETWEEN SANDBOXES, both halves: the tasks contacts handed this one, and the tasks this one handed to contacts.
// Either half works without the other; a sandbox is usually one side of a given contact's work and may be both.
export interface LinksSlice {
    // Inbound: the tasks contacts handed this one as messages (links/contacts/), keyed by contact.
    readonly contactTasks: TaskBook;
    // Outbound to contacts: the `task.*` messages this sandbox's agents send, each one's first attempt waited on.
    readonly contactSends: ContactSendsHub;
    // Outbound: tasks this sandbox's agents handed over, each on its parent's roster until it settles.
    readonly linkedChildren: LinkedChildren;
    // Words an agent's `send` has for a contact; undefined where no contact its conversation may use goes by the name.
    readonly contactWords: ContactWords;
    // A turn's contacts as tool servers on its lease, one per contact it may use (s2s/contacts/contact-mounts.ts).
    // `taken`: every other server name the turn mounts, which no contact's server may take (s2s/contacts/contact-mounts.ts).
    readonly contactMounts: (granted: readonly Capability[], lease: Pick<TurnLease, "open">, conversationId: string | undefined, taken?: ReadonlySet<string>) => Promise<AgentTool[]>;
}

const createLinksSlice = ({
    historyRoot,
    logger,
    whole,
}: {
    readonly historyRoot: string;
    readonly logger: Logger;
    readonly whole: () => Services;
}): LinksSlice => {
    const contactTasks = fileContactTasks(join(historyRoot, contactTasksDocument.path));
    const contactSends = contactSendsOf({ contacts: () => whole().s2s.contacts, outbox: () => whole().s2s.outbox, askers: () => askerDepsOf(whole()), zone: () => whole().s2s.core.deps.zone });
    // Read through `whole` at call time: the registry and the turns are composed after this slice.
    const linkedChildren = createLinkedChildren({
        conversations: {
            holdings: (holding) => whole().conversations.holdings(holding),
            send: (conversationId, message) => whole().conversations.send(conversationId, message),
        },
        entryOf: (conversationId) => {
            const entry = whole().agents.entry(conversationId);
            return entry === undefined ? undefined : { startedBy: entry.identity.startedBy, title: entry.social.title?.text };
        },
        profileOf: (conversationId) => {
            const entry = whole().agents.entry(conversationId);
            return entry === undefined ? undefined : conversationProfile(entry);
        },
        inboundHops: async (conversationId) => (await contactTasks.ownerOf(conversationId))?.task.hops,
        doors: { turns: { say: (said) => whole().turns.say(said) } },
        logger,
        historyPath: join(historyRoot, linkedChildrenDocument.path),
        reachAsPerson: personRoutesOf(whole),
        contacts: contactSends,
    });
    const contactMounts: LinksSlice["contactMounts"] = (granted, lease, conversationId, taken) =>
        contactMountsOf(
            {
                usable: contactSends.usable,
                supervisorOf: (id) => supervisorFor(whole().conversations, id),
                door: sdkServerDoor,
                call: (row, method, input, signal) => whole().s2s.calls.client.call(row, method, input, signal),
                mirrors: { status: (id) => whole().contactMirrors.status(id), sync: async (id) => whole().contactMirrors.sync(id) },
            },
            granted,
            lease,
            conversationId,
            taken,
        );
    return { contactTasks, contactSends, linkedChildren, contactWords: contactWordsOf(whole, contactSends), contactMounts };
};

export const linksSlice = defineSlice<LinksSlice>({
    build: ({ config, logger, whole }: Pick<CompositionCore, "config" | "logger" | "whole">) =>
        createLinksSlice({ historyRoot: config.historyRoot, logger, whole }),
});
