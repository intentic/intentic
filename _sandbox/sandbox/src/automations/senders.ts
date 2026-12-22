import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import type { ListenerMessage } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";

// Which lane a listener message runs in, decided by who sent it (Automation.senders). A lane is what the fire wears
// and whether a person has to release it; two senders resolving to different roles must never share a wake or a
// thread, which is why the lane also keys the batcher and the thread (listeners.ts).

export interface SenderLane {
    // The role the wake wears; undefined is no role, the full toolbox reaching no account.
    readonly actsAs: string | undefined;
    // The service the wake acts as (docs/architecture/access.md): a rule's own, else the automation's; undefined acts for
    // the owner, as a wake always did.
    readonly runAs?: string | undefined;
    // Held for a person on top of whatever the automation and the admission floor already say.
    readonly requireApproval: boolean;
}

// Whether a rule names this sender: by id, or another id the source vouches is theirs, or by any group the service
// reported on them. Never by name.
const named = (rule: NonNullable<Automation["senders"]>["rules"][number], author: ListenerMessage["author"]): boolean =>
    (rule.ids?.some((id) => id === author.id || author.aliases?.includes(id) === true) ?? false) || (rule.groups?.some((group) => author.groups?.includes(group)) ?? false);

// The lane for this sender, or undefined when they are not admitted at all. No `senders` means everyone the trigger's
// filters admit, wearing the automation's own role, which is what a listener did before rules existed.
export const senderLane = (automation: Automation, author: ListenerMessage["author"]): SenderLane | undefined => {
    const senders = automation.senders;
    if (senders === undefined) {
        return { actsAs: automation.actsAs, runAs: automation.runAs, requireApproval: false };
    }
    const rule = senders.rules.find((candidate) => named(candidate, author));
    if (rule !== undefined) {
        return { actsAs: rule.actsAs, runAs: rule.runAs ?? automation.runAs, requireApproval: rule.requireApproval === true };
    }
    switch (senders.others) {
        case "ignore":
            return undefined;
        case "hold":
            return { actsAs: automation.actsAs, runAs: automation.runAs, requireApproval: true };
        case "allow":
            return { actsAs: automation.actsAs, runAs: automation.runAs, requireApproval: false };
    }
};
