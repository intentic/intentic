import { ownDomainOf, removeOwnDomain, setOwnDomain } from "../world/ownDomain";
import { rowOf } from "../world/sandboxRegistry";
import { type PlatformRouter, refusePlatform } from "./serve";

// A sandbox's own domain as its owner sets it, over the clock of world/ownDomain.ts.

const owned = (sandboxId: string): string => rowOf(sandboxId)?.id ?? refusePlatform(`No sandbox ${sandboxId} on this account.`, 404);

export const sandboxDomainAnswers = {
    get: ({ sandboxId }) => ownDomainOf(owned(sandboxId)),
    set: ({ sandboxId, domain }) => setOwnDomain(owned(sandboxId), domain) ?? refusePlatform(`that is not a domain, such as dev.example.com`),
    check: ({ sandboxId }) => ownDomainOf(owned(sandboxId)),
    remove: ({ sandboxId }) => removeOwnDomain(owned(sandboxId)),
} satisfies NonNullable<PlatformRouter[`sandboxDomain`]>;
