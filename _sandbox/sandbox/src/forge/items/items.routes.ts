import { errorMessage } from "@intentic/base/errors";
import { forgeContract } from "@intentic/sandbox-contract/contracts/forge.contract";
import type { ForgeRepo } from "@intentic/sandbox-contract/schemas/forge";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { GitHost } from "../../capabilities/cli/git-access.js";
import { ciProjects, type CiProject } from "../../ci/projects.js";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import type { FetchFn } from "../http.js";
import { projectPage } from "../projects.js";
import { type ForgeItemsClient, forgeItemsFor } from "./items-client.js";

// The forge routes (contracts/forge.contract.ts): the issues and pull requests open on every mapped repository, read for
// the forge-inbox extension's backend, and the writes a person presses on its board passed along. Each re-resolves repo
// -> project and token per call, as every CI route does, so a stale screen never acts on a repository the workspace no
// longer maps; a forge's refusal comes back as BAD_GATEWAY carrying its own words. The writes reach no control token and
// no panel token (the contract's meta): only an extension's own, which checked who pressed.

// The connected account's login, kept for the process by account: it is read with every round of every board.
const logins = new Map<string, Promise<string | undefined>>();
const loginOf = (account: GitHost, client: ForgeItemsClient, warn: (error: Error) => void): Promise<string | undefined> => {
    const key = `${account.apiBase}\n${account.token}`;
    const known =
        logins.get(key) ??
        client.login(account).catch((error: Error) => {
            // Not kept: a forge that would not say now may say on the next round.
            logins.delete(key);
            warn(error);
            return undefined;
        });
    logins.set(key, known);
    return known;
};

// A forge's refusal is an upstream answer, not a daemon bug.
const upstream = async <T>(action: Promise<T>): Promise<T> => {
    try {
        return await action;
    } catch (error) {
        throw new ORPCError("BAD_GATEWAY", { message: errorMessage(error) });
    }
};

export const createForgeRoutes = (services: Services, fetchFn: FetchFn = fetch) => {
    const i = implement(forgeContract).$context<OrpcContext>();
    const onRepo = async <T>(repo: string, call: (client: ForgeItemsClient, project: CiProject) => Promise<T>): Promise<T> => {
        const project = (await ciProjects(services)).find((candidate) => candidate.repo === repo);
        if (project === undefined) {
            throw new ORPCError("NOT_FOUND", { message: `no GitHub or GitLab project is mapped for repo "${repo}"` });
        }
        return upstream(call(forgeItemsFor(project.account.provider, fetchFn), project));
    };
    const warnLogin = (error: Error): void => services.logger.warn({ err: errorMessage(error) }, "forge: the connected account's own login could not be read");
    return {
        repos: i.repos.handler(async () => ({
            repos: await Promise.all(
                (await ciProjects(services)).map(
                    async (project): Promise<ForgeRepo> => ({
                        repo: project.repo,
                        host: project.account.provider,
                        project: project.project,
                        url: projectPage(project),
                        ...opt("login", await loginOf(project.account, forgeItemsFor(project.account.provider, fetchFn), warnLogin)),
                    }),
                ),
            ),
        })),
        items: i.items.handler(({ input }) => onRepo(input.repo, (client, project) => client.list(project))),
        item: i.item.handler(({ input }) => onRepo(input.repo, (client, project) => client.read(project, input.kind, input.number))),
        file: i.file.handler(({ input: { repo, ...ask } }) => onRepo(repo, (client, project) => client.file(project, ask))),
        alerts: i.alerts.handler(({ input }) => onRepo(input.repo, async (client, project) => (await client.alerts?.(project)) ?? { alerts: [] })),
        alertsOn: i.alertsOn.handler(async ({ input }) => {
            await onRepo(input.repo, async (client, project) => {
                if (client.alertsOn === undefined) {
                    throw new Error("GitLab keeps no dependency alerts to switch on here");
                }
                await client.alertsOn(project);
            });
            return { ok: true as const };
        }),
        comment: i.comment.handler(async ({ input }) => {
            await onRepo(input.repo, (client, project) => client.comment(project, input.kind, input.number, input.body));
            return { ok: true as const };
        }),
        close: i.close.handler(async ({ input }) => {
            await onRepo(input.repo, (client, project) => client.close(project, input.kind, input.number, input.comment));
            return { ok: true as const };
        }),
        reopen: i.reopen.handler(async ({ input }) => {
            await onRepo(input.repo, (client, project) => client.reopen(project, input.kind, input.number));
            return { ok: true as const };
        }),
        merge: i.merge.handler(({ input }) => onRepo(input.repo, (client, project) => client.merge(project, input.number, { sha: input.sha, method: input.method }))),
    };
};
