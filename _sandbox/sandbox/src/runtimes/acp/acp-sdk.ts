import { createRequire } from "node:module";

// The Agent Client Protocol SDK, loaded by the first ACP connection, probe or model list rather than with the daemon:
// its generated message schemas are 2,391 zod schemas, 3.5 MB of heap and 8 MB of resident memory (2026-11-29, a fresh
// Node importing it over zod) that a sandbox running no ACP agent carried for nothing. Through require, which loads the
// ES module whole and synchronously and hands back the one instance `import` would, so every caller stays as it was.
type AcpSdk = typeof import("@agentclientprotocol/sdk/unstable");

let loaded: AcpSdk | undefined;

export const acpSdk = (): AcpSdk => {
    // SAFETY: require returns the entry's module namespace, the value a static import of it is typed as.
    loaded ??= createRequire(import.meta.url)("@agentclientprotocol/sdk/unstable") as AcpSdk;
    return loaded;
};
