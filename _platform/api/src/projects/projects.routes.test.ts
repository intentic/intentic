import { verifySandboxPass, verifySandboxPassPq } from "@intentic/sandbox-contract/sandbox-pass";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { identityKeyOf } from "../sign-in.js";
import { machineClient, testConfig } from "../testing.js";
import { identitySigningKeyPqOf } from "../token-signing/hybrid-keys.js";
import { projectsHttpRoutes } from "./projects.routes.js";

/* The directory is the whole fence of account-level routing: a pass is the receiver's only proof of who is asking. Pins
 * that `from` comes from the connect token; that a report with no person searches the caller's own account alone; that one
 * as a person names only that sandbox's people, toward sandboxes they already reach; and that no pass is minted to the
 * caller itself or to a sandbox with no address. */

const config = testConfig();
const ACME = { id: `org_acme`, name: `Acme` };

// A sandbox's public id, 12 hex as a pass wants it.
const tunnelOf = (id: string) => sha256Hex(id).slice(0, 12);

interface Box {
    id: string;
    ownerId: string;
    owner: { email: string };
    tunnelId: string;
    name: string;
    daemonUrl: string | null;
    tokenDigest: string;
    removedAt: Date | null;
    org: { id: string; name: string } | null;
    // What its daemon said on its last announce that it verifies.
    daemonTokens: string[];
    members: { email: string; acceptedAt: Date | null }[];
}
const box = (id: string, ownerId: string, over: Partial<Box> = {}): Box => ({
    id: `sbx-${id}`,
    ownerId,
    owner: { email: `${ownerId}@x.test` },
    tunnelId: tunnelOf(id),
    name: id,
    daemonUrl: `https://sandbox-${id}.sbx.test`,
    tokenDigest: sha256Hex(`tok-${id}`),
    removedAt: null,
    org: null,
    daemonTokens: [],
    members: [],
    ...over,
});
const accepted = (email: string) => ({ email, acceptedAt: new Date(0) });
// Ada owns ops, app and fresh; Bob owns billing, lab and an "App" of his own, and gave Ada a place on each, unaccepted on lab.
const BOXES = [
    box(`ops`, `ada`, { members: [accepted(`cy@x.test`)] }),
    box(`app`, `ada`),
    box(`fresh`, `ada`, { daemonUrl: null }),
    box(`gone`, `ada`, { removedAt: new Date(0) }),
    box(`work`, `ada`, { org: ACME }),
    box(`billing`, `bob`, { org: ACME, daemonTokens: [`pa2`, `sp2`], members: [accepted(`ada@x.test`)] }),
    box(`lab`, `bob`, { members: [{ email: `ada@x.test`, acceptedAt: null }] }),
    box(`bobs-app`, `bob`, { name: `App`, members: [accepted(`ada@x.test`)] }),
];
const claim = (sandboxId: string, project: string) => ({ ownerId: BOXES.find((row) => row.id === `sbx-${sandboxId}`)?.ownerId, sandboxId: `sbx-${sandboxId}`, project: `github.com/acme/${project}` });
const CLAIMS = [claim(`app`, `app`), claim(`fresh`, `fresh`), claim(`work`, `work`), claim(`billing`, `billing`), claim(`bobs-app`, `shared`), claim(`app`, `shared`)];

const { prisma } = memoryDb({
    sandbox: memoryTable(BOXES),
    projectClaim: memoryTable(CLAIMS, { relations: { sandbox: (row) => BOXES.find((held) => held.id === row.sandboxId) } }),
});
const call = machineClient(`/projects`, projectsHttpRoutes({ config, prisma }));

const passOf = (body: Record<string, unknown>) => {
    const pass = String(body[`pass`]);
    return pass.startsWith(`sp2.`)
        ? { version: 2, ...verifySandboxPassPq(identitySigningKeyPqOf(config).public, pass, Date.now()) }
        : { version: 1, ...verifySandboxPass(identityKeyOf(config), pass, Date.now()) };
};

describe(`resolving a project on the caller's own account`, () => {
    const resolve = (from: string | undefined, project: string) => call(`/resolve`, from, { project });

    it(`answers the owning sandbox's address and a pass from the caller, whatever spelling the project came in`, async () => {
        const { status, body } = await resolve(`tok-ops`, `git@github.com:Acme/App.git`);
        expect({ status, body }).toMatchObject({ status: 200, body: { project: `github.com/acme/app`, sandboxId: tunnelOf(`app`), address: `https://sandbox-app.sbx.test` } });
        expect(passOf(body)).toMatchObject({ version: 1, from: tunnelOf(`ops`), fromName: `ops`, to: tunnelOf(`app`), project: `github.com/acme/app` });
        expect(body).not.toHaveProperty(`crossesOrg`);
    });

    // Crossing an organisation's line is allowed and said: in the answer, and in the pass the receiver trusts.
    it(`says when a report crosses an organisation's line, either way`, async () => {
        for (const [from, project, crossesOrg] of [
            [`tok-ops`, `github.com/acme/work`, { to: ACME }],
            [`tok-work`, `github.com/acme/app`, { from: ACME }],
        ] as const) {
            const { body } = await resolve(from, project);
            expect(body[`crossesOrg`]).toEqual(crossesOrg);
            expect(passOf(body)).toMatchObject({ crossesOrg });
        }
    });

    it.each([
        [`no token`, undefined, `github.com/acme/app`, 404],
        [`an unknown token`, `tok-nobody`, `github.com/acme/app`, 404],
        [`another account's claim`, `tok-ops`, `github.com/acme/billing`, 404],
        [`a project that is no repository`, `tok-ops`, `app`, 400],
        [`a claim of the caller's own`, `tok-app`, `github.com/acme/app`, 409],
        [`a target with no address`, `tok-ops`, `github.com/acme/fresh`, 409],
    ])(`refuses %s`, async (_what, from, project, status) => {
        const answer = await resolve(from, project);
        expect(answer.status).toBe(status);
        expect(answer.body).not.toHaveProperty(`pass`);
    });

    it(`lists the projects the caller claims`, async () => {
        expect((await call(`/mine`, `tok-app`)).body).toEqual({ projects: [`github.com/acme/app`, `github.com/acme/shared`] });
    });
});

describe(`routing as a person`, () => {
    const ada = `ada@x.test`;

    it(`reaches another owner's sandbox the person accepted a place on, the pass naming the scope and the person`, async () => {
        const { status, body } = await call(`/route`, `tok-ops`, { scope: `drop`, person: `Ada@X.test`, sandbox: `billing` });
        expect({ status, body }).toMatchObject({ status: 200, body: { scope: `drop`, sandboxId: tunnelOf(`billing`), crossesOrg: { to: ACME } } });
        expect(body).not.toHaveProperty(`project`);
        // sp2, since that daemon said it verifies one.
        expect(passOf(body)).toMatchObject({ version: 2, from: tunnelOf(`ops`), to: tunnelOf(`billing`), scope: `drop`, person: ada });
    });

    it(`names a sandbox by id when two the person is in share a name`, async () => {
        const both = await call(`/route`, `tok-ops`, { scope: `task`, person: ada, sandbox: `app` });
        expect(both).toMatchObject({ status: 409, body: { candidates: [{ sandboxId: tunnelOf(`app`) }, { sandboxId: tunnelOf(`bobs-app`) }] } });
        expect((await call(`/route`, `tok-ops`, { scope: `task`, person: ada, sandbox: tunnelOf(`bobs-app`) })).body).toMatchObject({ name: `App` });
    });

    it(`finds a report's sandbox by claim among those the person reaches, across owners, or asks which`, async () => {
        const { body } = await call(`/route`, `tok-ops`, { scope: `report`, person: ada, project: `https://github.com/acme/billing.git` });
        expect(body).toMatchObject({ scope: `report`, project: `github.com/acme/billing`, sandboxId: tunnelOf(`billing`) });
        expect(passOf(body)).toMatchObject({ scope: `report`, project: `github.com/acme/billing`, person: ada });
        const shared = await call(`/route`, `tok-ops`, { scope: `report`, person: ada, project: `github.com/acme/shared` });
        expect(shared).toMatchObject({ status: 409, body: { candidates: [{}, {}] } });
        // With no person, the asking sandbox's owner's own claims alone.
        expect((await call(`/route`, `tok-ops`, { scope: `report`, project: `github.com/acme/shared` })).body).toMatchObject({ sandboxId: tunnelOf(`app`) });
    });

    it.each([
        [`a person who is not on the asking sandbox`, `tok-app`, { scope: `read`, person: `cy@x.test`, sandbox: `ops` }, 403],
        [`a place never accepted`, `tok-ops`, { scope: `read`, person: ada, sandbox: `lab` }, 404],
        [`a sandbox the person is not in`, `tok-ops`, { scope: `read`, person: `cy@x.test`, sandbox: `billing` }, 404],
        [`a removed sandbox`, `tok-ops`, { scope: `task`, person: ada, sandbox: `gone` }, 404],
        [`a removed sandbox asking`, `tok-gone`, { scope: `task`, person: ada, sandbox: `app` }, 404],
        [`one with no address yet`, `tok-ops`, { scope: `task`, person: ada, sandbox: `fresh` }, 409],
        [`another account's claim with no person`, `tok-ops`, { scope: `report`, project: `github.com/acme/billing` }, 404],
        [`an ask as nobody`, `tok-ops`, { scope: `drop`, sandbox: `billing` }, 400],
        [`an ask with no target`, `tok-ops`, { scope: `drop`, person: ada }, 400],
        [`a project outside a report`, `tok-ops`, { scope: `drop`, person: ada, sandbox: `billing`, project: `github.com/a/b` }, 400],
        [`a report of nothing`, `tok-ops`, { scope: `report` }, 400],
    ])(`refuses %s`, async (_what, from, body, status) => {
        const answer = await call(`/route`, from, body);
        expect(answer.status).toBe(status);
        expect(answer.body).not.toHaveProperty(`pass`);
    });
});
