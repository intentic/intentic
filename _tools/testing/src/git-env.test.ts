import { dropGitUrlRewrites, type GitEnv } from "./git-env.js";

test("url rewrites leave the environment's git config, and the rest is renumbered in order", () => {
    const env: GitEnv = {
        GIT_CONFIG_COUNT: "4",
        GIT_CONFIG_KEY_0: "url.http://127.0.0.1:8790/a/.insteadOf",
        GIT_CONFIG_VALUE_0: "https://github.com/",
        GIT_CONFIG_KEY_1: "user.name",
        GIT_CONFIG_VALUE_1: "intentic",
        GIT_CONFIG_KEY_2: "url.http://127.0.0.1:8790/b/.pushInsteadOf",
        GIT_CONFIG_VALUE_2: "git@gitlab.com:",
        GIT_CONFIG_KEY_3: "user.email",
        GIT_CONFIG_VALUE_3: "agent@intentic.dev",
        HOME: "/root",
    };

    dropGitUrlRewrites(env);

    expect(env).toEqual({
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "user.name",
        GIT_CONFIG_VALUE_0: "intentic",
        GIT_CONFIG_KEY_1: "user.email",
        GIT_CONFIG_VALUE_1: "agent@intentic.dev",
        HOME: "/root",
    });
});

test("an environment without git config is left as it is", () => {
    const env: GitEnv = { HOME: "/root", GIT_CONFIG_COUNT: "x" };

    dropGitUrlRewrites(env);

    expect(env).toEqual({ HOME: "/root", GIT_CONFIG_COUNT: "x" });
});
