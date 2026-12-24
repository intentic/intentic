import { createHash } from "node:crypto";
import { forgeAccount, forgeForkOwner, forgeRepository, type InputParameter, type SenderFacts } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { jsonOf } from "@intentic/sandbox-contract/schemas/device-backups";
import { z } from "zod";
import { otherInput } from "../../blocks/inputs.js";
import type { ArrivingInput } from "../../blocks/inputs-store.js";
import { githubTrust, githubWrites } from "../../forge/items/github-items.js";
import { opt } from "../../opt.js";
import type { AutomationRecord } from "../automations-store.js";

/* WHO CAUSED A WEBHOOK'S CALL (2026-12-24), for the sandbox's blocks (blocks/blocks-service.ts). A call signed by GitHub's
   own scheme says it in fields GitHub always sends; any other names it where the trigger says to look (`sender`). A call
   that names nobody came in as nothing, and no block can stop it. */

type EventTrigger = Extract<AutomationRecord["trigger"], { readonly kind: "event" }>;

const AccountSchema = z.object({ id: z.number(), login: z.string(), type: z.string().optional() });
const ItemSchema = z.object({
    title: z.string().optional(),
    html_url: z.string().optional(),
    user: AccountSchema.nullish().catch(undefined),
    author_association: z.string().optional(),
    head: z.object({ repo: z.object({ id: z.number(), owner: AccountSchema }).nullish() }).optional().catch(undefined),
});
const GithubCallSchema = z.object({
    sender: AccountSchema.optional().catch(undefined),
    repository: z.object({ id: z.number(), full_name: z.string() }).optional().catch(undefined),
    issue: ItemSchema.optional().catch(undefined),
    pull_request: ItemSchema.optional().catch(undefined),
});

const factsOf = ({ id, login, type }: z.infer<typeof AccountSchema>, writes: boolean): SenderFacts => ({ id: String(id), shown: login, trusted: githubTrust(type, writes) });

// Everybody the call names: whoever wrote the item, whoever acted on it, and the owner of the fork it comes from. What the
// call says of its author (that they write to the repository) is said of the other two only where they are the author.
const githubPeople = ({ sender, repository }: z.infer<typeof GithubCallSchema>, item: z.infer<typeof ItemSchema> | undefined): InputParameter[] => {
    const author = item?.user ?? undefined;
    const head = item?.head?.repo ?? undefined;
    const ownBranch = head !== undefined && head.id === repository?.id;
    const writes = ownBranch || githubWrites(item?.author_association);
    const facts = (account: z.infer<typeof AccountSchema>): SenderFacts => factsOf(account, writes && account.id === author?.id);
    return [
        ...(author === undefined ? [] : [forgeAccount("github", facts(author))]),
        ...(sender === undefined ? [] : [forgeAccount("github", facts(sender))]),
        ...(head === undefined || ownBranch ? [] : [forgeForkOwner("github", facts(head.owner))]),
    ];
};

const githubCall = (body: unknown): { readonly parameters: InputParameter[]; readonly title?: string; readonly url?: string } => {
    const call = GithubCallSchema.safeParse(body).data;
    if (call === undefined) {
        return { parameters: [] };
    }
    const item = call.pull_request ?? call.issue;
    const people = githubPeople(call, item);
    return {
        parameters: people.length === 0 || call.repository === undefined ? people : [...people, forgeRepository("github", call.repository.full_name)],
        ...opt("title", item?.title),
        ...opt("url", item?.html_url),
    };
};

const at = (body: unknown, path: string): string | undefined => {
    const found = path.split(".").reduce<unknown>((value, key) => (typeof value === "object" && value !== null && Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined), body);
    return typeof found === "number" || (typeof found === "string" && found !== "") ? String(found) : undefined;
};

// A value names somebody on one webhook alone: two services may both number their accounts from one.
const namedSender = (automationId: string, body: unknown, path: string): InputParameter[] => {
    const sender = at(body, path)?.slice(0, 200);
    return sender === undefined ? [] : [{ name: "webhook.sender", value: `${automationId}:${sender}`, what: `Sender on the webhook ${automationId}`.slice(0, 80), shown: sender, size: "one" }];
};

/** The call as an input from outside, or undefined for one that names nobody. */
export const webhookInput = (automation: Pick<AutomationRecord, "id">, trigger: EventTrigger, payload: string, deliveryId: string | undefined, now: number): ArrivingInput | undefined => {
    const body = jsonOf(payload, z.unknown());
    const github = trigger.signature?.scheme === "github" ? githubCall(body) : { parameters: [] };
    const parameters = [...github.parameters, ...(trigger.sender === undefined ? [] : namedSender(automation.id, body, trigger.sender))];
    if (parameters.length === 0) {
        return undefined;
    }
    const id = deliveryId ?? `${String(now)}-${createHash("sha256").update(payload).digest("hex").slice(0, 12)}`;
    const title = "title" in github && github.title !== undefined ? github.title : `Webhook: ${automation.id}`;
    return otherInput({ id: `${automation.id}/${id}`, at: now, source: "webhook", title: title.slice(0, 200), parameters, ...("url" in github ? opt("url", github.url) : {}) });
};
