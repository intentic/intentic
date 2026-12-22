import { organisationRules, policyOf, withoutRecovery } from "./phone-policy.js";
import { CALL_MS, type PhoneRulesDeps, type RulesClient } from "./phone-rules-deps.js";

/* The line to one phone: it is sent the whole policy, and asked how it holds it. */

export interface PhoneLine {
    // Work on one phone, one piece after the last: two policies sent at once could land in either order.
    readonly inTurn: <T>(id: string, work: () => Promise<T>) => Promise<T>;
    readonly send: (id: string) => Promise<void>;
    // Told now when it is up, else woken for it: it is sent everything as it dials in. A failure is made good the same way.
    readonly tell: (id: string) => void;
    // How it holds its rules now, asked rather than worked out from what it lost: a page that says "holding" of a phone
    // that stopped is worse than none. One that goes before it answers says so itself as it next connects.
    readonly reread: (id: string, client: RulesClient) => Promise<void>;
    // The code that frees a phone by hand is over once the phone is free, which it says by taking the policy that ends its
    // management or, where it could read no more of that policy than its end, in what it reports of itself.
    readonly spendCode: (id: string) => Promise<unknown>;
}

const queueByPhone = (): PhoneLine["inTurn"] => {
    const tails = new Map<string, Promise<unknown>>();
    return <T>(id: string, work: () => Promise<T>): Promise<T> => {
        const next = (tails.get(id) ?? Promise.resolve()).then(work, work);
        tails.set(id, next);
        const settled = (): void => {
            if (tails.get(id) === next) {
                tails.delete(id);
            }
        };
        next.then(settled, settled);
        return next;
    };
};

export const createPhoneLine = (deps: PhoneRulesDeps): PhoneLine => {
    const inTurn = queueByPhone();

    const spendCode = (id: string): Promise<unknown> =>
        deps.store.update(id, (current) => (current === undefined || current.config.managed || current.recovery === undefined ? current : withoutRecovery(current)));

    const reread = async (id: string, client: RulesClient): Promise<void> => {
        const facts = await client.describe(undefined, { signal: AbortSignal.timeout(CALL_MS) }).catch((err: unknown) => {
            deps.logger.info({ err, id }, "phone rules: the phone did not say how it holds its rules");
            return undefined;
        });
        const held = facts?.rules;
        if (held !== undefined) {
            await deps.signals.hear(id, (heard) => ({ ...heard, held }));
            deps.changed();
        }
    };

    const send = (id: string): Promise<void> =>
        inTurn(id, async () => {
            const client = deps.client(id);
            const record = await deps.store.get(id);
            if (client === undefined || record === undefined) {
                return;
            }
            const policy = policyOf(record, await organisationRules(deps), deps.now());
            await client.setRules(policy, { signal: AbortSignal.timeout(CALL_MS) });
            // It answers once it has let go, so what it was managed by, and the code that would have released it, are over.
            await deps.signals.hear(id, (heard) =>
                heard.held === undefined ? heard : { ...heard, held: { ...heard.held, revision: policy.revision, ...(policy.managed ? {} : { management: "none" }) } },
            );
            await spendCode(id);
            deps.changed();
            // Let go, it is the device's owner no longer; asked to be managed, it waits for its user's answer.
            await reread(id, client);
        });

    const tell = (id: string): void => {
        const told = deps.client(id) === undefined ? deps.wake(id).then(() => undefined) : send(id);
        told.catch((error: Error) => deps.logger.warn({ err: error, id }, "phone rules: the phone was not told; it is as it next connects"));
    };

    return { inTurn, send, tell, reread, spendCode };
};
