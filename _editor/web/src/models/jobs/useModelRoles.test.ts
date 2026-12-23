import "@intentic/testing/dom";
import { coreModelRoleEntries, type ModelRoleEntry, RunRoleSchema } from "@intentic/sandbox-contract/models/model-roles";
import { effectScope, ref } from "vue";
import * as routesOriginal from "../../client/sandbox/useDaemonRoutes";

// The jobs the Models page places and a run button resolves by id: what the daemon serves, or, from a daemon older than
// `GET /settings/model-roles` (2026-11-26), the table it held.

const supported = ref(true);
jest.doMock(`../../client/sandbox/useDaemonRoutes`, () => ({ ...routesOriginal, supportsRoute: () => supported.value, supportsRouteAt: () => supported.value }));

const { queryClient } = await import("../../lib/queryPersistence");
const { rpcKey } = await import("../../lib/queryKeys");
const { useModelRoles } = await import("./useModelRoles");

const AUDIT: ModelRoleEntry = {
    id: `nightly-audit`,
    label: `Nightly audits`,
    blurb: `The audit run each night.`,
    kind: `run`,
    icon: `wrench`,
    setup: `medium`,
    extension: `acme.audit`,
    enabled: false,
};

const readBoth = () => {
    const scope = effectScope(true);
    const both = scope.run(() => {
        const { roles, worn } = useModelRoles();
        return { roles: roles.value, worn: worn.value };
    });
    scope.stop();
    return both;
};
const read = (): readonly ModelRoleEntry[] | undefined => readBoth()?.roles;

afterEach(() => {
    supported.value = true;
    queryClient.clear();
});

test(`a daemon that serves the list is read as it serves it, a switched-off extension's job included`, () => {
    const served = [...coreModelRoleEntries(), AUDIT];
    queryClient.setQueryData(rpcKey(`settings.modelRoles`), { roles: served });
    expect(read()).toEqual(served);
});

test(`a daemon older than the list gets its original jobs in order, with extension ownership`, () => {
    supported.value = false;
    const roles = read() ?? [];
    expect(roles.filter((role) => role.extension !== undefined).map((role) => [role.id, role.extension])).toEqual([
        [`pipeline-fix`, `intentic.pipelines`],
        [`deployment-fix`, `intentic.deployments`],
        [`maintenance-chore`, `intentic.maintenance`],
        [`documentation-run`, `intentic.documentation`],
        [`acceptance-run`, `intentic.acceptance`],
    ]);
    expect(roles.every((role) => role.enabled)).toBe(true);
    expect(roles.map((role) => role.id)).toEqual(RunRoleSchema.options);
});

// (2026-12-23) Roles are served beside the jobs. A daemon from before then answers without them, and its cards hold their
// own models: the list read and the roles not is what tells one from an answer still on its way.
test(`the roles come with the jobs, and are undefined from a daemon that places none`, () => {
    const maya = { id: `role-maya`, role: `maya`, label: `Maya`, on: `high` };
    queryClient.setQueryData(rpcKey(`settings.modelRoles`), { roles: [AUDIT], worn: [maya] });
    expect(readBoth()).toEqual({ roles: [AUDIT], worn: [maya] });
    queryClient.setQueryData(rpcKey(`settings.modelRoles`), { roles: [AUDIT] });
    expect(readBoth()).toEqual({ roles: [AUDIT], worn: undefined });
});
