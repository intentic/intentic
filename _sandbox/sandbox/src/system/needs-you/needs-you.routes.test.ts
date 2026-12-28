import type { sandboxContract } from "@intentic/sandbox-contract";
import { gitContract } from "@intentic/sandbox-contract/contracts/git.contract";
import { membersContract } from "@intentic/sandbox-contract/contracts/members.contract";
import { providersContract } from "@intentic/sandbox-contract/contracts/providers.contract";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { unstubbed } from "@intentic/testing";
import { call, implement, type Router } from "@orpc/server";
import { contextAs, type OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import { createNeedsYouRoutes } from "./needs-you.routes.js";
import { personActor, toolActor } from "../../auth/actor.js";

// GET /system/needs-you over the daemon's own procedures: each asked as the caller, so the list says nothing its reader
// could not have read. Which rows follow from the answers is the contract's (models/needs-you/needs-rule.test.ts).

type SandboxRouter = Router<typeof sandboxContract, OrpcContext>;

const context = (tier?: MemberTier): OrpcContext =>
    contextAs(tier === undefined ? toolActor("loopback") : personActor({ email: "ada@example.com", tier, methods: ["google"] }), {
        headers: new Headers(),
        method: "GET",
        url: "/system/needs-you",
    });

// The three procedures these tests answer, each noting who it was asked as; every other read fails, taking its row alone.
const asked: string[] = [];
const noted = (name: string, by: OrpcContext): void => void asked.push(`${name} as ${by.actor.reach.tier}`);
const router = {
    git: {
        remoteRepos: implement(gitContract).$context<OrpcContext>().remoteRepos.handler(({ context: by }) => {
            noted("git.remoteRepos", by);
            return { repos: [{ repo: "shop", host: "github.com", project: "ada/shop" }] };
        }),
    },
    members: {
        requests: implement(membersContract).$context<OrpcContext>().requests.handler(({ context: by }) => {
            noted("members.requests", by);
            return { requests: [{ email: "bob@example.com", at: 1, place: "Secrets", want: "viewer" }] };
        }),
    },
    providers: {
        list: implement(providersContract).$context<OrpcContext>().list.handler(({ context: by }) => {
            noted("providers.list", by);
            return { native: [], agents: [], endpoints: [], loops: {} };
        }),
    },
    // SAFETY: a stand-in for the assembled router, holding the procedures the tests answer and no other.
} as unknown as SandboxRouter;

const routes = (vm = false) =>
    createNeedsYouRoutes(
        unstubbed<Services>("services", {
            config: { sandbox: { vm, name: "" } } as Services["config"],
            workspace: { root: "/nowhere" } as Services["workspace"],
            logger: { info: () => undefined } as unknown as Services["logger"],
            capabilities: { list: async () => [] } as unknown as Services["capabilities"],
            capabilityDismissals: { list: async () => [] } as unknown as Services["capabilityDismissals"],
        }),
        () => router,
    );

beforeEach(() => {
    asked.length = 0;
});

test("answers from the daemon's own procedures, a failed read taking only its own row", async () => {
    const { rows } = await call(routes().needsYou, undefined, { context: context() });
    expect(rows.map((row) => row.kind)).toEqual(["noAccount", "access"]);
});

test("asks each read as the caller, and none their tier may not read", async () => {
    const { rows } = await call(routes().needsYou, undefined, { context: context("viewer") });
    expect(rows).toEqual([{ kind: "noAccount", owed: true }]);
    expect(asked.toSorted()).toEqual(["git.remoteRepos as viewer", "providers.list as viewer"]);
});
