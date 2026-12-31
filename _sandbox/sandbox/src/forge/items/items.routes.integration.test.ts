import { unstubbed } from "@intentic/testing";
import { call } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { ciWorkspace } from "../../ci/ci.testing.js";
import type { Services } from "../../composition.js";
import { scriptedForge } from "../forge.testing.js";
import { createForgeRoutes } from "./items.routes.js";
import { toolActor } from "../../auth/actor.js";

/* The forge routes as the forge-inbox extension's backend calls them: every mapped repository with the connected
   account's login, a repository's items through its own forge, and a refusal in the forge's words. A GitLab remote, so
   the suite reads the same wherever git rewrites github.com's URLs (a sandbox's credential gateway does). */

const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/forge/items", actor: toolActor("loopback") };

const harness = async (script: Record<string, unknown>) => {
    const { root, capabilities } = await ciWorkspace("gitlab");
    // The login is kept for the process by token, so each case brings its own.
    await capabilities.upsert({ id: "gitlab", kind: "cli", config: { provider: "gitlab", url: "https://gitlab.example.com", token: root } });
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        capabilities,
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {} }),
    });
    const forge = scriptedForge(script);
    return { ...forge, routes: createForgeRoutes(services, forge.fetchFn) };
};

test("every mapped repository is listed with its page and the account's login, read once; one the forge will not say is asked again", async () => {
    const { routes, asks } = await harness({ "GET /user": { username: "owner" } });
    const listed = { repos: [{ repo: "app", host: "gitlab" as const, project: "group/app", url: "https://gitlab.example.com/group/app", login: "owner" }] };
    expect(await call(routes.repos, undefined, { context })).toEqual(listed);
    expect(await call(routes.repos, undefined, { context })).toEqual(listed);
    expect(asks()).toEqual(["GET /user"]);

    const refusing = await harness({});
    expect((await call(refusing.routes.repos, undefined, { context })).repos[0]?.login).toBeUndefined();
    await call(refusing.routes.repos, undefined, { context });
    expect(refusing.asks()).toHaveLength(2);
});

test("a repository the workspace does not map is not found, and the forge is never asked", async () => {
    const { routes, calls } = await harness({});
    await expect(call(routes.items, { repo: "elsewhere" }, { context })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(calls).toEqual([]);
});

test("a write the forge refuses comes back in its words; a merge it refuses is answered, not thrown", async () => {
    const { routes, asks } = await harness({
        "POST /issues/3/notes": Response.json({ message: "403 Forbidden" }, { status: 403 }),
        "PUT /merge_requests/9/merge": Response.json({ message: "SHA does not match HEAD of source branch" }, { status: 409 }),
    });
    await expect(call(routes.comment, { repo: "app", kind: "issue", number: 3, body: "On it." }, { context })).rejects.toMatchObject({
        code: "BAD_GATEWAY",
        message: expect.stringContaining("403 Forbidden"),
    });
    expect(await call(routes.merge, { repo: "app", number: 9, sha: "abc", method: "merge" }, { context })).toEqual({ merged: false, message: "SHA does not match HEAD of source branch" });
    expect(asks()).toEqual(["POST /issues/3/notes", "PUT /merge_requests/9/merge"]);
});

test("a file is asked for by a path inside the repository and by commits, nothing that would reach another part of the forge", async () => {
    const { routes, asks } = await harness({ "GET /repository/files/a.ts/raw": "words" });
    const file = { repo: "app", number: 9, path: "a.ts", from: "f04c000", to: "4ead000" };
    expect(await call(routes.file, file, { context })).toEqual({ before: "words", after: "words" });
    for (const outside of [{ path: "../../user" }, { path: "/user" }, { was: "a/../../b" }, { from: "main" }, { to: "4ead000&x=1" }]) {
        await expect(call(routes.file, { ...file, ...outside }, { context })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(asks()).toHaveLength(2);
});
