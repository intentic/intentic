import type { DomainRecord, SandboxDomainAnswer } from "@intentic/api-contract";
import { parseOwnDomain } from "@intentic/sandbox-contract/ids/own-domain";
import { answerAtDomain, rowOf } from "./sandboxRegistry";

// A DOMAIN OF THE VISITOR'S OWN, PLAYED: the records turn up one at a time as somebody would add them (the apps' with
// Cloudflare's proxy left on at first, the mistake most made), then the certificate is issued and the sandbox answers.
// Nothing here looks at DNS; the clock moves it.

const EDGE = `ingress.sbx.example.dev`;
const SECOND = 1_000;
const STEPS = { sandbox: 4, proof: 8, apps: 16, certificate: 24, live: 28 } as const;

const set = new Map<string, { readonly domain: string; readonly at: number }>();

const recordsOf = (domain: string, passed: number): DomainRecord[] => {
    const seen = (at: number): Pick<DomainRecord, `state`> => ({ state: passed >= at ? `ok` : passed < 2 ? `unchecked` : `missing` });
    return [
        { kind: `sandbox`, type: `CNAME`, name: domain, value: EDGE, ...seen(STEPS.sandbox) },
        {
            kind: `apps`,
            type: `CNAME`,
            name: `*.${domain}`,
            value: EDGE,
            ...(passed >= STEPS.proof && passed < STEPS.apps ? { state: `proxied` } : seen(STEPS.apps)),
        },
        {
            kind: `proof`,
            type: `CNAME`,
            name: `_acme-challenge.${domain}`,
            value: `_acme-challenge.0123456789ab.sbx.example.dev`,
            ...seen(STEPS.proof),
        },
    ];
};

export const ownDomainOf = (sandboxId: string): SandboxDomainAnswer => {
    const held = set.get(sandboxId);
    if (held === undefined) {
        return { offered: true, supported: true, domain: null };
    }
    const passed = (Date.now() - held.at) / SECOND;
    const state = passed < STEPS.apps ? `records` : passed < STEPS.certificate ? `certificate` : passed < STEPS.live ? `sandbox` : `live`;
    if (state === `live` && rowOf(sandboxId)?.ownDomain === undefined) {
        answerAtDomain(sandboxId, held.domain);
    }
    return {
        offered: true,
        supported: true,
        domain: { domain: held.domain, state, records: recordsOf(held.domain, passed), checkedAt: new Date().toISOString() },
    };
};

/** Undefined for what is no domain. */
export const setOwnDomain = (sandboxId: string, typed: string): SandboxDomainAnswer | undefined => {
    const domain = parseOwnDomain(typed);
    if (domain === undefined) {
        return undefined;
    }
    answerAtDomain(sandboxId, undefined);
    set.set(sandboxId, { domain, at: Date.now() });
    return ownDomainOf(sandboxId);
};

export const removeOwnDomain = (sandboxId: string): SandboxDomainAnswer => {
    set.delete(sandboxId);
    answerAtDomain(sandboxId, undefined);
    return ownDomainOf(sandboxId);
};
