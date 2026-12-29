import type { IntenticOsPartUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";

// THE PARTS UNDER NAMES A PERSON KNOWS. The base counts some fifty of them (a service each, kinds of the kernel's work, a
// container each); the list has a line for the browser, this app, the screen, the sound, Docker, what starts with the
// computer, every sandbox by its name, and the system itself, and a line that stands for several opens into them. A part
// this app has no word for is the system's, under the name the base gave it. Pure.

export const FAMILIES = [`sandbox`, `gone`, `browser`, `app`, `screen`, `sound`, `docker`, `programs`, `system`, `unexplained`] as const;
/** `gone`: containers that no sandbox here has any more, those a sandbox had before an update among them. */
export type Family = (typeof FAMILIES)[number];

const NAMED: Readonly<Record<string, Family>> = {
    "session/browser": `browser`,
    // The service that starts it, and the one everything asks Docker through.
    browser: `browser`,
    docker: `docker`,
    "session/app": `app`,
    "session/sound": `sound`,
    engine: `docker`,
    containerd: `docker`,
    "work/builds": `docker`,
    unexplained: `unexplained`,
};
const FOLDERS: Readonly<Record<string, Family>> = { session: `screen`, programs: `programs`, work: `gone` };

/** What the sandboxes' containers are called, by part. */
export type Names = Readonly<Record<string, string>>;

export const familyOf = (part: string, names: Names): Family => {
    if (names[part] !== undefined) {
        return `sandbox`;
    }
    return NAMED[part] ?? FOLDERS[part.split(`/`)[0] ?? ``] ?? `system`;
};

/** One line of the list, and the parts it stands for. */
export interface PartGroup {
    /** Holds from one reading to the next, so an open line stays open. */
    readonly key: string;
    readonly family: Family;
    /** A sandbox's name. */
    readonly name?: string;
    readonly parts: readonly IntenticOsPartUsage[];
}

export const groupsOf = (parts: readonly IntenticOsPartUsage[], names: Names): readonly PartGroup[] => {
    const groups = new Map<string, { family: Family; name?: string; parts: IntenticOsPartUsage[] }>();
    for (const part of parts) {
        const family = familyOf(part.part, names);
        const name = names[part.part];
        // By its name: a sandbox recreated meanwhile is still that sandbox, were both its containers named.
        const key = family === `sandbox` ? `sandbox ${name}` : family;
        const group = groups.get(key);
        if (group === undefined) {
            groups.set(key, { family, ...(family === `sandbox` && name !== undefined ? { name } : {}), parts: [part] });
        } else {
            group.parts.push(part);
        }
    }
    return [...groups].map(([key, group]) => ({ key, ...group }));
};
