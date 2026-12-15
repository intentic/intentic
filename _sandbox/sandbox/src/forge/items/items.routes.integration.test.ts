import { mkdtempSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { defaultGit } from "@intentic/base/git";
import { unstubbed } from "@intentic/testing";
import { call, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import { fileCapabilitiesStore } from "../../capabilities/capabilities-store.js";
import type { Services } from "../../composition.js";
import type { FetchFn } from "../http.js";
import { createForgeRoutes } from "./items.routes.js";

/* The forge routes as the forge-inbox extension's backend calls them: every mapped repository with the connected
   account's login, a repository's items through its own forge, and a refusal in the forge's words. A GitLab remote, so
   the suite reads the same wherever git rewrites github.com's URLs (a sandbox's credential gateway does). */

const context: OrpcContext = { headers: new Headers(), method: "POST", url: "/forge/items" };

const harness = async (answer: (method: string, url: string) => Response) => {
    const root = mkdtempSync(join(tmpdir(), "forge-routes-"));
    const dir = join(root, "app");
    await mkdir(dir, { recursive: true });
    await defaultGit(dir, ["init", "--quiet"]);
    await defaultGit(dir, ["remote", "add", "origin", "git@gitlab.example.com:group/app.git"]);
    const capabilities = fileCapabilitiesStore(join(root, STATE_DIR, "config", "capabilities.json"));
    await capabilities.upsert({ id: "gitlab", kind: "cli", config: { provider: "gitlab", url: "https://gitlab.example.com", token: `T-${root}` } });
    const services = unstubbed<Services>("services", {
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        capabilities,
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {} }),
    });
    const calls: string[] = [];
    const fetchFn: FetchFn = async (input, init) => {
        const method = init?.method ?? "GET";
        calls.push(`${method} ${String(input)}`);
        return answer(method, String(input));
    };
    return { routes: createForgeRoutes(services, fetchFn), calls };
};

test("every mapped repository is listed with its page and the connected account's login, read once for the account", async () => {
    const { routes, calls } = await harness((_method, url) => (url.endsWith("/user") ? Response.json({ username: "owner" }) : new Response("no", { status: 404 })));
    const first = await call(routes.repos, undefined, { context });
    expect(first).toEqual({ repos: [{ repo: "app", host: "gitlab", project: "group/app", url: "https://gitlab.example.com/group/app", login: "owner" }] });
    await call(routes.repos, undefined, { context });
    expect(calls.filter((line) => line.endsWith("/user"))).toHaveLength(1);
});

test("a login the forge will not say is left out, and asked again next time", async () => {
    const { routes, calls } = await harness(() => new Response("forbidden", { status: 403 }));
    expect((await call(routes.repos, undefined, { context })).repos[0]?.login).toBeUndefined();
    await call(routes.repos, undefined, { context });
    expect(calls.filter((line) => line.endsWith("/user"))).toHaveLength(2);
});

test("a repository the workspace does not map is not found, and the forge is never asked", async () => {
    const { routes, calls } = await harness(() => Response.json([]));
    await expect(call(routes.items, { repo: "elsewhere" }, { context })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(calls).toEqual([]);
});

test("a write the forge refuses comes back in its words, as an upstream answer", async () => {
    const { routes, calls } = await harness(() => Response.json({ message: "403 Forbidden" }, { status: 403 }));
    const refused = call(routes.comment, { repo: "app", kind: "issue", number: 3, body: "On it." }, { context });
    await expect(refused).rejects.toBeInstanceOf(ORPCError);
    await expect(refused).rejects.toMatchObject({ code: "BAD_GATEWAY", message: expect.stringContaining("403 Forbidden") });
    expect(calls).toEqual(["POST https://gitlab.example.com/api/v4/projects/group%2Fapp/issues/3/notes"]);
});

test("a merge is passed along held to the head the person saw, and the forge's refusal answered, not thrown", async () => {
    const { routes, calls } = await harness((method) => (method === "PUT" ? Response.json({ message: "SHA does not match HEAD of source branch" }, { status: 409 }) : Response.json({})));
    expect(await call(routes.merge, { repo: "app", number: 9, sha: "abc", method: "merge" }, { context })).toEqual({ merged: false, message: "SHA does not match HEAD of source branch" });
    expect(calls).toEqual(["PUT https://gitlab.example.com/api/v4/projects/group%2Fapp/merge_requests/9/merge"]);
});
