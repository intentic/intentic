import type { AccessProfileEntry } from "@intentic/sandbox-contract/schemas/access-profiles";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { serviceSummary } from "./serviceSummary";

await registerExtensionMessages(extensionIdOf(manifest), messages);

const LIMITED: AccessProfileEntry = {
    id: `limited`,
    label: `Limited`,
    origin: `sandbox`,
    tools: { files: `read`, shell: false },
    credentials: { capabilities: [], secrets: [] },
    aiAccounts: [],
};

// What an automation may do is read here before it is saved: a missing profile must not read as no limits, nor an empty
// list of accounts as all of them.
it.each<[string, string | undefined, readonly AccessProfileEntry[], string]>([
    [
        `its profile's limits, empty lists included`,
        `limited`,
        [LIMITED],
        `Limited · Read-only files · No commands · Connections: 0 · AI accounts: None`,
    ],
    [`a profile that cannot be read`, `limited`, [], `Profile unavailable: limited`],
    [`no profile at all`, undefined, [LIMITED], `All steward access`],
])(`a service says %s`, (_name, profile, profiles, said) => {
    expect(serviceSummary({ id: `support`, steward: `support@example.test`, profile }, profiles)).toBe(`Steward: support@example.test · ${said}`);
});
