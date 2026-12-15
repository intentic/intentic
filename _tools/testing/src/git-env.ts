// An agent's shell in a sandbox carries git config through the environment (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_<n>,
// GIT_CONFIG_VALUE_<n>), among it `url.<proxy>.insteadOf` rewrites of github.com and gitlab.com onto the sandbox's
// credential proxy. A test that gives a repository a forge remote then reads it back as the proxy's address, so a
// suite that maps remotes by host fails in an agent's shell and passes everywhere else. The rest of what the
// environment says (the commit identity) stays.

const REWRITE = /^url\..*\.(push)?insteadof$/iu;

/** The process environment, or a stand-in for it. */
export type GitEnv = Record<string, string | undefined>;

/** Takes every `url.*.insteadOf` and `url.*.pushInsteadOf` entry out of the environment's git config, renumbering the rest. */
export const dropGitUrlRewrites = (env: GitEnv): void => {
    const count = Number.parseInt(env["GIT_CONFIG_COUNT"] ?? "", 10);
    if (!Number.isInteger(count) || count <= 0) {
        return;
    }
    const entries: [string, string][] = [];
    for (let index = 0; index < count; index += 1) {
        const key = env[`GIT_CONFIG_KEY_${index}`];
        const value = env[`GIT_CONFIG_VALUE_${index}`];
        delete env[`GIT_CONFIG_KEY_${index}`];
        delete env[`GIT_CONFIG_VALUE_${index}`];
        if (key !== undefined && value !== undefined && !REWRITE.test(key)) {
            entries.push([key, value]);
        }
    }
    entries.forEach(([key, value], index) => {
        env[`GIT_CONFIG_KEY_${index}`] = key;
        env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
    env["GIT_CONFIG_COUNT"] = String(entries.length);
};
