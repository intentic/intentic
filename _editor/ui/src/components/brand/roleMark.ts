import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import type { RoleLike } from "./roleFace.js";
import { ROLE_COLORS, ROLE_ICONS } from "./roleIcons.js";
import { roleSpecialty } from "./roleSpecialty.js";

// Keep a stable colour for names that don't describe a job, including roles made for repositories.
function colorForId(id: string): string {
    let hash = 2166136261;
    for (let i = 0; i < id.length; i++) {
        hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
    }
    return ROLE_COLORS[(hash >>> 0) % ROLE_COLORS.length]!;
}

export function roleMark(role: RoleLike) {
    const kind = role.id === FULL_ACCESS_ROLE ? "all" : role.id === NO_ACCOUNTS_ROLE ? "none" : roleSpecialty(role);
    const icon = ROLE_ICONS[kind];
    const pigment = kind === "project" || kind === "other" ? colorForId(role.id) : icon.pigment;
    return { kind, path: icon.path, ink: `color-mix(in oklab, ${pigment} 70%, var(--color-content))` };
}
