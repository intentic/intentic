import { evaluateWhen, parseWhen } from "@intentic/base/when";
import { roleAllowsCapability } from "@intentic/sandbox-contract/policy/role-capability";
import { type ApprovalSummary, pastLimit, type PostApprovalSummary, type PostLimit, postLength } from "@intentic/sandbox-contract/schemas/approvals";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { builtInRole, isBuiltInRole, type Role } from "@intentic/sandbox-contract/schemas/roles";
import type { Services } from "../composition.js";
import { type PostChannel, postChannels } from "./post-channels.js";

// THE LIMIT A POST IS HELD TO (2026-12-28): its platform's, counted as the platform counts, or the higher one its account
// has. Only for a platform whose card declares its own count (`channel.messageCount`): string length calls a post with one
// long link too long where the site takes it, so on every other platform the board only warns.

// What the limits are read from: the cards, the roles and the connected accounts.
interface LimitSources {
    readonly channels: ReadonlyMap<string, PostChannel>;
    readonly roles: readonly Role[];
    readonly capabilities: readonly Capability[];
}

// The accounts on this platform the post may go out as. The turn publishing it picks among them, so all of them count.
const accountsOf = ({ roles, capabilities }: LimitSources, platform: string, actsAs: string | undefined): readonly Capability[] => {
    const here = capabilities.filter((capability) => capability.kind === "browser" && capability.config.platform === platform);
    if (isBuiltInRole(actsAs)) {
        return builtInRole(actsAs).accounts === "all" ? here : [];
    }
    const role = roles.find((entry) => entry.id === actsAs);
    return role === undefined ? [] : here.filter((capability) => roleAllowsCapability(capability, role.capabilities));
};

/** What `post` is held to, or undefined where nothing refuses it for its length. */
const postLimitOf = (sources: LimitSources, post: Pick<PostApprovalSummary, "platform" | "actsAs">): PostLimit | undefined => {
    const platform = post.platform.toLowerCase();
    const facts = sources.channels.get(platform)?.card.channel;
    if (facts?.messageLimit === undefined || facts.messageCount === undefined) {
        return undefined;
    }
    const held: PostLimit = { limit: facts.messageLimit, count: facts.messageCount };
    if (facts.longerMessages === undefined) {
        return held;
    }
    const longer = parseWhen(facts.longerMessages.when);
    const accounts = accountsOf(sources, platform, post.actsAs);
    // The shortest among them decides: which one the turn would post from is not known yet.
    const short = accounts.find((account) => !evaluateWhen(longer, account.config));
    if (short !== undefined) {
        return { ...held, account: short.id };
    }
    return accounts.length === 0 ? held : { ...held, limit: facts.longerMessages.limit };
};

const sourcesOf = async (services: Services): Promise<LimitSources> => {
    const [channels, roles, capabilities] = await Promise.all([postChannels(services), services.roles.list(), services.capabilities.list()]);
    return { channels, roles, capabilities };
};

const goesOut = (item: ApprovalSummary): item is PostApprovalSummary => item.kind === "post" && item.status !== "done" && item.status !== "running";

/** What each post still to go out is held to, by its id; undefined where no post is. */
export const postLimitsOf = async (services: Services, items: readonly ApprovalSummary[]): Promise<Record<string, PostLimit> | undefined> => {
    const posts = items.filter(goesOut);
    if (posts.length === 0) {
        return undefined;
    }
    const sources = await sourcesOf(services);
    const limits = posts.flatMap((post) => {
        const limit = postLimitOf(sources, post);
        return limit === undefined ? [] : [[post.id, limit] as const];
    });
    return limits.length === 0 ? undefined : Object.fromEntries(limits);
};

/** Why a yes to this item is refused for its length, in words for the person giving it; undefined when it is not. */
export const tooLongToPost = async (services: Services, item: ApprovalSummary): Promise<string | undefined> => {
    if (item.kind !== "post") {
        return undefined;
    }
    const sources = await sourcesOf(services);
    const held = postLimitOf(sources, item);
    if (held === undefined || !pastLimit(item.content, held)) {
        return undefined;
    }
    const site = sources.channels.get(item.platform.toLowerCase())?.card.catalog.name ?? item.platform;
    const account = held.account === undefined ? `` : `, or allow longer posts on the account "${held.account}" if ${site} lets it post them`;
    return `this post counts ${postLength(item.content, held.count)} characters and ${site} takes ${held.limit}: shorten it${account}`;
};
