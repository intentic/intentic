import { sandboxFaceOf } from "@intentic/ui";
import { queryClient } from "../../../lib/queryPersistence";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { installSandboxFaces, sandboxAt } from "../sandboxFaces";
import { SANDBOX_LIST_KEY } from "../useSandbox";

// Which of the reader's sandboxes a recorded address is of, and what of it leaves for the kit.

const row = (name: string, daemonUrl: string | null) => ({ name, image: null, daemonUrl });
const rows = [
    row(`unbound`, null),
    row(`shinobi`, `https://sandbox-a4ba63bf2aa5.sbx.intentic.dev`),
    row(`home`, `https://box.example.com/daemon`),
];

it(`knows a sandbox by its minted id, whichever zone the address was recorded under`, () => {
    expect(sandboxAt(`https://sandbox-a4ba63bf2aa5.sbx.intentic.dev`, rows)?.name).toBe(`shinobi`);
    expect(sandboxAt(`https://sandbox-a4ba63bf2aa5.radarsu.com/`, rows)?.name).toBe(`shinobi`);
});

it(`knows one behind its owner's domain by the host`, () => {
    expect(sandboxAt(`https://BOX.example.com`, rows)?.name).toBe(`home`);
});

it.each([`https://sandbox-000000000000.sbx.intentic.dev`, `https://other.example.com`, `local`, ``])(`knows nobody at %p`, (url) => {
    expect(sandboxAt(url, rows)).toBeUndefined();
});

it(`hands the kit a name and a logo, never the row and its token`, () => {
    installSandboxFaces();
    const url = `https://sandbox-a4ba63bf2aa5.sbx.intentic.dev`;
    expect(sandboxFaceOf(url)).toBeUndefined();
    queryClient.setQueryData(SANDBOX_LIST_KEY, [{ ...sandboxSummary({ id: `a` }), name: `shinobi`, image: `data:image/png;base64,AA==`, daemonUrl: url, token: `secret` }]);
    expect(sandboxFaceOf(url)).toEqual({ name: `shinobi`, image: `data:image/png;base64,AA==` });
    expect(sandboxFaceOf(undefined)).toBeUndefined();
});
