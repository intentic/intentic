import { phoneRulesContract } from "@intentic/sandbox-contract/contracts/phone-rules.contract";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { noteAudit } from "../../audit/audit-http.js";
import { operatorHere } from "../../auth/operator.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { type PhoneRefusal, PhoneRulesRefused } from "./phone-refusal.js";
import type { PhoneReader } from "./phone-rules.js";

// The phone rules door (docs/architecture/phone-rules.md). Who may change them is the contract's floor; who may see a
// phone is asked here, since the person who carries it is often a guest: they are answered about their own phone, and any
// other is no phone at all.

const STATUS = { missing: "NOT_FOUND", invalid: "BAD_REQUEST", stale: "CONFLICT", forbidden: "FORBIDDEN" } as const satisfies Readonly<Record<PhoneRefusal, string>>;

const answered = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
        return await work();
    } catch (error) {
        if (error instanceof PhoneRulesRefused) {
            throw new ORPCError(STATUS[error.reason], { message: error.message });
        }
        throw error;
    }
};

export const createPhoneRulesRoutes = (services: Pick<Services, "auth" | "ownerEmail" | "phoneRules">) => {
    const { phoneRules } = services;
    const i = implement(phoneRulesContract).$context<OrpcContext>();
    const readerOf = (context: OrpcContext): PhoneReader => ({ manages: operatorHere(services, context), email: context.identity?.email });
    return {
        list: i.list.handler(({ context }) => answered(async () => ({ phones: await phoneRules.list(readerOf(context)) }))),
        get: i.get.handler(({ input, context }) => answered(() => phoneRules.get(input.id, readerOf(context)))),
        save: i.save.handler(({ input: { id, revision, ...config }, context }) =>
            answered(async () => {
                const by = context.identity?.name ?? context.identity?.email ?? (await services.ownerEmail()) ?? "this sandbox's owner";
                noteAudit({ target: id, details: { rules: config.rules.length, managed: config.managed } });
                return phoneRules.save(id, config, by, revision);
            }),
        ),
        signals: i.signals.handler(({ input: { id, ...query }, context }) => answered(() => phoneRules.signalsOf(id, readerOf(context), query))),
        time: i.time.handler(({ input: { id, ...ask }, context }) =>
            answered(async () => {
                const reader = readerOf(context);
                await phoneRules.get(id, reader);
                noteAudit({ target: id, details: { rule: ask.rule, minutes: ask.minutes } });
                return phoneRules.time(id, ask, { manages: reader.manages, who: reader.email ?? "phone" });
            }),
        ),
        answer: i.answer.handler(({ input: { id, ask, answer, minutes } }) =>
            answered(() => {
                noteAudit({ target: id, details: { answer, ...opt("minutes", minutes) } });
                return phoneRules.answer(id, ask, { give: answer === "give", minutes });
            }),
        ),
        endTime: i.endTime.handler(({ input: { id, exception } }) => answered(() => phoneRules.endTime(id, exception))),
        close: i.close.handler(({ input: { id, ...ask } }) =>
            answered(async () => {
                noteAudit({ target: id, details: { minutes: ask.minutes, after: ask.after } });
                return (await phoneRules.close(id, ask, { manages: true })).state;
            }),
        ),
        open: i.open.handler(({ input: { id, closure } }) =>
            answered(() => {
                noteAudit({ target: id });
                return phoneRules.open(id, closure, { manages: true });
            }),
        ),
        recovery: i.recovery.handler(({ input: { id } }) =>
            answered(async () => {
                noteAudit({ target: id });
                return { code: await phoneRules.recovery(id) };
            }),
        ),
    };
};
