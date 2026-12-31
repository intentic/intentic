import type { GitHost } from "../capabilities/cli/git-access.js";
import { opt } from "../opt.js";
import { CiRateLimited } from "./refusals.js";
import type { ForgeProject } from "./projects.js";
import type { ForgeClient } from "./client.js";
import type { FetchFn } from "./http.js";
import type { ForgeItemsClient } from "./items/items-client.js";

// What CI asks and what the Issues & PRs board asks share the account's rate limit. Repository creation and deployment
// reports handle each request independently.

// GitHub counts a GraphQL query against a limit of its own, so one being spent says nothing of the other.
type ForgeLimit = "rest" | "graphql";

// When each account's limit lifts, kept per transport like the job lists, so one test's stand-in never cools another's.
// An account is its API and its token: the limit is the token's, whichever repository asked.
const cooldowns = new WeakMap<FetchFn, Map<string, number>>();

/** Asks a forge with the cooldown in front: while the account's limit is spent, every call on it fails at once with the
 *  same typed refusal instead of spending a request the forge will refuse, so the poller, the hook reconcile and the
 *  boards all wait it out without each knowing about it. */
export const cooling = (fetchFn: FetchFn, limit: ForgeLimit = "rest") => {
    const held = cooldowns.get(fetchFn) ?? new Map<string, number>();
    cooldowns.set(fetchFn, held);
    return async <R>(account: GitHost, call: () => Promise<R>): Promise<R> => {
        const key = `${account.apiBase}\n${account.token}\n${limit}`;
        const until = held.get(key);
        if (until !== undefined && Date.now() < until) {
            throw new CiRateLimited(`${account.host}'s API`, until);
        }
        held.delete(key);
        try {
            return await call();
        } catch (error) {
            if (error instanceof CiRateLimited) {
                held.set(key, Math.max(held.get(key) ?? 0, error.until));
            }
            throw error;
        }
    };
};

// One project call of a client, cooled by its account.
const guardOf =
    (fetchFn: FetchFn, limit?: ForgeLimit) =>
    <A extends unknown[], R>(call: (project: ForgeProject, ...rest: A) => Promise<R>) => {
        const ask = cooling(fetchFn, limit);
        return (project: ForgeProject, ...rest: A): Promise<R> => ask(project.account, () => call(project, ...rest));
    };

export const cooled = (client: ForgeClient, fetchFn: FetchFn): ForgeClient => {
    const guard = guardOf(fetchFn);
    return {
        createRepository: client.createRepository,
        reportDeployment: client.reportDeployment,
        listRuns: guard(client.listRuns),
        failedJobs: guard(client.failedJobs),
        failedSteps: guard(client.failedSteps),
        passedJobs: guard(client.passedJobs),
        run: guard(client.run),
        dispatch: guard(client.dispatch),
        allJobs: guard(client.allJobs),
        workflowSource: guard(client.workflowSource),
        jobLog: guard(client.jobLog),
        rerun: guard(client.rerun),
        rerunFailed: guard(client.rerunFailed),
        annotations: guard(client.annotations),
        cancel: guard(client.cancel),
        ensureHook: guard(client.ensureHook),
        removeHook: guard(client.removeHook),
        repository: guard(client.repository),
    };
};

/** The issues and pull requests client, cooled the same way; `listLimit` is the one its open list counts against. */
export const cooledItems = (client: ForgeItemsClient, fetchFn: FetchFn, listLimit?: ForgeLimit): ForgeItemsClient => {
    const guard = guardOf(fetchFn);
    return {
        login: (account) => cooling(fetchFn)(account, () => client.login(account)),
        list: guardOf(fetchFn, listLimit)(client.list),
        read: guard(client.read),
        file: guard(client.file),
        ...opt("alerts", client.alerts === undefined ? undefined : guard(client.alerts)),
        ...opt("alertsOn", client.alertsOn === undefined ? undefined : guard(client.alertsOn)),
        comment: guard(client.comment),
        close: guard(client.close),
        reopen: guard(client.reopen),
        merge: guard(client.merge),
    };
};
