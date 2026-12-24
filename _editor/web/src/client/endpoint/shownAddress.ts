import { hostOwnerId } from "@intentic/sandbox-contract/ids/hostnames";
import { ownAddress } from "@intentic/sandbox-contract/ids/own-domain";
import { provideShownAddress } from "@intentic/ui";
import { useSandbox } from "../sandbox/useSandbox";

/**
 * The open sandbox's addresses read under its owner's domain wherever a person reads, copies or opens one, once the
 * platform says the sandbox answers there (`ownDomain` on its row). Called once at boot (main.ts).
 */
export const installShownAddresses = ({ active }: Pick<ReturnType<typeof useSandbox>, `active`> = useSandbox()): void => {
    provideShownAddress((url) => {
        const { ownDomain: domain, daemonUrl } = active.value ?? {};
        const sandboxId = typeof daemonUrl === `string` && URL.canParse(daemonUrl) ? hostOwnerId(new URL(daemonUrl).host) : undefined;
        return ownAddress(url, domain === undefined || sandboxId === undefined ? undefined : { domain, sandboxId });
    });
};
