import { containerDrift } from "./container-requirements.js";

const CURRENT = { SANDBOX_PUBLIC_URL: "https://sandbox-0738cd6b5027.sbx.intentic.dev", SANDBOX_GRANT: "ig1.payload.sig", INGRESS_URL: "https://ingress.intentic.dev" };

it.each<[string, Readonly<Record<string, string | undefined>>, readonly string[]]>([
    [`a current container`, CURRENT, []],
    [`one from before the grant`, { SANDBOX_PUBLIC_URL: CURRENT.SANDBOX_PUBLIC_URL }, [`SANDBOX_GRANT`, `INGRESS_URL`]],
    [`one without the edge's address`, { ...CURRENT, INGRESS_URL: undefined }, [`INGRESS_URL`]],
    // Blank is a dropped value replayed through `-e NAME=`.
    [`one whose grant is blank`, { ...CURRENT, SANDBOX_GRANT: `   ` }, [`SANDBOX_GRANT`]],
    // No public address, no evidence it was meant to be reachable.
    [`one never given an address`, { CONNECT_TOKEN: `tok`, SANDBOX_PUBLIC_URL: `` }, []],
])("%s lacks what it cannot be reached without", (_name, env, missing) => {
    expect(containerDrift(env).map((gap) => [gap.key, gap.missing])).toEqual(missing.length === 0 ? [] : [[`reachability`, missing]]);
});
