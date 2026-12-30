import "@intentic/testing/dom";
import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { wakeNames, type WakeNaming } from "./wakeNames";

// Which names a device waits for, and whose each is.
const role = (id: string, wakeWord?: string): Role => ({ id, capabilities: [], ...(wakeWord === undefined ? {} : { wakeWord }) });
const TENI = role(`teni`, `Teni`);
const MAX = role(`max`, `Max`);
const QUIET = role(`quiet`);

test.each<[string, Partial<WakeNaming>, readonly (readonly [string, string | undefined])[]]>([
    [`every named role's, in the order they answer`, { roles: [QUIET, TENI, MAX], served: `Teni` }, [[`Teni`, `teni`], [`Max`, `max`]]],
    [`the one the settings serve, for a person who may see no named role`, { roles: [QUIET], served: `Teni` }, [[`Teni`, undefined]]],
    [`none where no role has one`, { roles: [QUIET] }, []],
    [`their assistant's alone, for a person who only talks with it`, { roles: [TENI, MAX], served: `Teni`, assistant: { actsAs: `max` } }, [[`Max`, undefined]]],
    [`the first there is, for an assistant whose role has none`, { roles: [TENI, QUIET], assistant: { actsAs: `quiet` } }, [[`Teni`, undefined]]],
])(`listens for %s`, (_name, naming, names) => {
    expect(wakeNames({ roles: [], served: undefined, assistant: undefined, ...naming }).map(({ word, role: called }) => [word, called?.id])).toEqual(names as never);
});
