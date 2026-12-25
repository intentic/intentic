import { extensionIdOf } from "@intentic/extension-manifest";
import type { Context } from "hono";
import type { AppEnv } from "../../app-env.js";
import { callingExtension } from "../../auth/grants.js";
import { type ExtensionHost, type InstalledExtension, installedExtensions } from "../../capabilities/extension-inventory/installed-extensions.js";
import type { Services } from "../../composition.js";

/**
 * The identity (publisher.name) of the extension whose token a request carries, or undefined for a request that carries
 * none (a person, a panel, an agent, a program). Read from the token, never from the body, so a caller cannot speak as
 * an extension it is not.
 */
export const callingExtensionIdentity = async (
    services: Pick<Services, "extensionBackend"> & ExtensionHost,
    header: (name: string) => string | null | undefined,
): Promise<string | undefined> => {
    const caller = callingExtension(services.extensionBackend.verifyExtensionToken, header);
    if (caller === undefined) {
        return undefined;
    }
    const extension = (await installedExtensions(services)).find((candidate) => candidate.id === caller.id);
    return extension === undefined ? undefined : extensionIdOf(extension.manifest);
};

// The calling extension, or the refusal to answer with.
export const ownCaller = async (services: Pick<Services, "extensionBackend"> & ExtensionHost, c: Context<AppEnv>): Promise<InstalledExtension | Response> => {
    const caller = callingExtension(services.extensionBackend.verifyExtensionToken, (name) => c.req.header(name));
    if (caller === undefined) {
        return c.json({ error: "these routes answer an extension's own token only" }, 403);
    }
    const extension = (await installedExtensions(services)).find((candidate) => candidate.id === caller.id);
    return extension ?? c.json({ error: `no installed extension "${caller.id}"` }, 404);
};

/** A route that answers an extension's own token only, and only about that extension. */
export const ownDoor =
    (services: Pick<Services, "extensionBackend"> & ExtensionHost, answer: (c: Context<AppEnv>, extension: InstalledExtension) => Promise<Response>) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const extension = await ownCaller(services, c);
        return extension instanceof Response ? extension : answer(c, extension);
    };
