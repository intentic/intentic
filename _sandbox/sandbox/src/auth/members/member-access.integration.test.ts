import type { Hono } from "hono";

import { ATTACHMENTS_DIR } from "@intentic/sandbox-contract/state/workspace-state";
import type { MemberTier } from "@intentic/sandbox-contract/schemas/shared";
import { createApp } from "../../app.js";
import type { AppEnv } from "../../app-env.js";
import { services } from "../../harness/route-services.testing.js";
import { proven, rejectForbidden } from "../../harness/route-client.testing.js";

// The floors themselves are held for every route by ../route-reach.test.ts and sandbox-contract's member-reach.test.ts;
// this asserts the running middleware applies them, on the surface the browser drives, where the two can drift apart.

// Statuses read as permission only: 403 is refused, anything else was let through to its handler.
const refusedAs = (role: MemberTier) => {
    const app: Hono<AppEnv> = createApp(services({ auth: { authorize: async () => proven(`member@example.com`, role), authorizeOwner: rejectForbidden } }));
    return async (method: string, url: string): Promise<boolean> => {
        const headers = { authorization: `Bearer member`, "content-type": `application/json` };
        return (await app.request(url, method === `GET` ? { method, headers } : { method, headers, body: `{}` })).status === 403;
    };
};

const attachment = (path: string): string => `/workspace/upload?path=${encodeURIComponent(`${ATTACHMENTS_DIR}/u1/${path}`)}`;

// One row per thing an invited member comes to do, and the lowest tier that may do it. Every way to change the tree
// shares one floor, or a member could create a file they can't then rename or delete.
const TIERS: readonly MemberTier[] = [`viewer`, `collaborator`, `writer`, `maintainer`];
const SURFACE: readonly (readonly [needs: MemberTier, method: string, url: string])[] = [
    [`viewer`, `GET`, `/agents`],
    [`viewer`, `GET`, `/workspace/tree`],
    [`viewer`, `POST`, `/agent/attach`],
    [`collaborator`, `POST`, `/agent`],
    [`collaborator`, `POST`, attachment(`note.txt`)],
    [`writer`, `POST`, `/workspace/upload?path=scratch.txt`],
    // It starts under the attachments dir and climbs out, so it is a write to the workspace proper.
    [`writer`, `POST`, attachment(`../../../../../hooks/lint-edit.mjs`)],
    [`writer`, `POST`, `/workspace/dir`],
    [`writer`, `POST`, `/workspace/move`],
    [`writer`, `POST`, `/workspace/copy`],
    [`writer`, `DELETE`, `/workspace/entry`],
    [`maintainer`, `POST`, `/agents/abc/land`],
    [`maintainer`, `GET`, `/secrets`],
];

test.each(TIERS)("a %s is let into exactly the acts at or below their tier", async (tier) => {
    const refused = refusedAs(tier);
    const answers: Record<string, boolean> = {};
    for (const [, method, url] of SURFACE) {
        answers[`${method} ${url}`] = await refused(method, url);
    }
    expect(answers).toEqual(Object.fromEntries(SURFACE.map(([needs, method, url]) => [`${method} ${url}`, TIERS.indexOf(tier) < TIERS.indexOf(needs)])));
});

// A guest sits under the tiers with a list of its own (member-reach.ts guestReach): its chat, its attachments and its
// fenced folders are open; past conversations, the box, every ship control and any path nothing serves are shut.
test("a guest reaches its chat and its own folders, and nothing of the past or the box", async () => {
    const refused = refusedAs(`guest`);
    const open = [`GET /agents`, `POST /agent/attach`, `DELETE /members/self`, `POST ${attachment(`note.txt`)}`, `GET /workspace/tree`];
    const shut = [`POST /workspace/upload?path=app/main.ts`, `GET /sessions`, `GET /secrets`, `POST /agents/abc/land`, `POST /system/ws-ticket`, `GET /no/such/route`];
    const admitted = async (rows: readonly string[]) => {
        const through: string[] = [];
        for (const row of rows) {
            const [method = ``, url = ``] = row.split(` `);
            if (!(await refused(method, url))) {
                through.push(row);
            }
        }
        return through;
    };
    expect(await admitted(open)).toEqual(open);
    expect(await admitted(shut)).toEqual([]);
});
