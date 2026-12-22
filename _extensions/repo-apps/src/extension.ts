import type { Activation, ExtensionContext, IntenticApi } from "@intentic/extension-api";
import { bindHost } from "./host";
import { t } from "./i18n.js";

/* repo-apps activation: bind the host handle, then register two directory views: Tests (id `apps`, its name until
   2026-12-20, kept so a pin or link to it still opens) and Dependencies. */
export const activate = (api: IntenticApi, context: ExtensionContext): void => {
    bindHost(api);
    context.subscriptions.push(
        api.views.register({
            id: `apps`,
            label: t(`extension.tests`),
            surface: `directory`,
            detect: (repos) =>
                repos.flatMap((repo): Activation[] => {
                    if (repo.monorepo) {
                        return [{ key: repo.repo, title: repo.repo, repo: repo.repo, props: { monorepo: true } }];
                    }
                    if (repo.tests) {
                        return [{ key: repo.repo, title: repo.repo, icon: `bolt`, props: { repo: repo.repo, monorepo: false } }];
                    }
                    return [];
                }),
            view: async () => (await import(`./TestsView.vue`)).default,
        }),
        api.views.register({
            id: `dependencies`,
            label: t(`extension.dependencies`),
            surface: `directory`,
            detect: (repos) =>
                repos
                    .filter((repo) => repo.monorepo)
                    .map((repo) => ({ key: repo.repo, title: repo.repo, repo: repo.repo })),
            view: async () => (await import(`./DependenciesView.vue`)).default,
        }),
    );
};
