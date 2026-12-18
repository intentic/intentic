import { type ExtensionManifest, toolServersOf } from "@intentic/extension-manifest";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";

// WHICH EXTENSIONS A TOOL CEILING CAN NAME: the ones whose own agent tools or agent plugin (skills, commands, subagents)
// a turn gets only when its `extensions` shelf lets it (the daemon's agent-mounts.ts and extension-mcp.ts, matched by the
// installed extension's id). A tool server per card follows that card's credential instead, so an extension serving
// only those, or giving agents nothing, is not offered: ticking it would change nothing.

/** Whether a ceiling's `extensions` list decides anything about this extension's part in a turn. */
export const givesAgents = (manifest: ExtensionManifest): boolean =>
    manifest.contributes?.agent !== undefined || toolServersOf(manifest).some((server) => server.perCard === undefined);

/** One extension a ceiling can name, with what its mark is drawn from. */
export interface CeilingExtension {
    readonly id: string;
    readonly name: string;
    /** Who publishes it, for one installed or written here; a built-in is named bare, as its tile names it. */
    readonly publisher: string | undefined;
    readonly art: string | undefined;
    readonly logo: string | undefined;
    readonly icon: string | undefined;
    /** Named by the ceiling but not an enabled extension giving agents anything here (switched off, removed, or never
     *  installed): still listed, so the list never hides a name it holds. */
    readonly absent: boolean;
}

const entryOf = (extension: ExtensionSummary, absent: boolean): CeilingExtension => ({
    id: extension.id,
    name: extension.manifest.name,
    publisher: extension.source === `builtin` ? undefined : extension.manifest.publisher,
    art: extension.manifest.art,
    logo: extension.manifest.logo,
    icon: extension.manifest.icon,
    absent,
});

/**
 * What a ceiling's extension list offers: every enabled extension giving agents something, in the inventory's order,
 * then each id the list names that is none of those, so a name the profile holds stays visible and can be unticked.
 */
export const ceilingExtensions = (installed: readonly ExtensionSummary[], named: readonly string[] | undefined): CeilingExtension[] => {
    const offered = installed.filter((extension) => extension.enabled && givesAgents(extension.manifest)).map((extension) => entryOf(extension, false));
    const listed = new Set(offered.map((entry) => entry.id));
    const kept = [...new Set(named ?? [])]
        .filter((id) => !listed.has(id))
        .map((id): CeilingExtension => {
            const found = installed.find((extension) => extension.id === id);
            return found === undefined
                ? { id, name: id, publisher: undefined, art: undefined, logo: undefined, icon: undefined, absent: true }
                : entryOf(found, true);
        });
    return [...offered, ...kept];
};
