import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import type { RoleLike } from "./roleFace.js";
import { roleSpecialty, type RoleSpecialty } from "./roleSpecialty.js";

// Each cut is drawn on the same 32-unit square. A continuous base below the facets keeps edges crisp at fractional zoom.
interface Cut {
    readonly body: string;
    readonly light: string;
    readonly shade: string;
}

const CUTS = {
    // All the layers of an account stack, and a single empty layer from the same stack.
    all: {
        body: "M2 10 16 3l14 7-14 7Z M2 14l14 7 14-7v4l-14 7-14-7Z M2 21l14 7 14-7v3l-14 7-14-7Z",
        light: "M2 10 16 3l14 7-14 7Z",
        shade: "M16 21l14-7v4l-14 7Z M16 28l14-7v3l-14 7Z",
    },
    none: {
        body: "M2 13l14-8 14 8v5l-14 9-14-9Z M9 13l7 4 7-4-7-4Z",
        light: "M2 13l14-8 14 8-14 8Z M9 13l7 4 7-4-7-4Z",
        shade: "M16 21l14-8v5l-14 9Z",
    },
    design: {
        body: "M3 29 7 12l12-9 10 10-9 12Z",
        light: "M7 12l12-9 3 3-10 10-9 13Z",
        shade: "M3 29l12-12a3 3 0 1 1 2 2L7 28Z M20 25l9-12-3-3-10 12Z",
    },
    code: {
        body: "M2 16 12 5l4 4-7 7 7 7-4 4Z M17 9l4-4 10 11-10 11-4-4 7-7Z",
        light: "M2 16 12 5l4 4-7 7Z M17 9l4-4 10 11h-7Z",
        shade: "M24 16h7L21 27l-4-4Z",
    },
    research: {
        body: "M3 9l7-6h8l6 6v8l-2 3 9 7-4 4-8-9-3 2H9l-6-6Z M8 11v5l4 4h3l5-4v-5l-4-4h-4Z",
        light: "M3 9l7-6h8l6 6-4 2-4-4h-4l-4 4-5 7Z",
        shade: "M19 22l3-2 9 7-4 4Z",
    },
    writing: {
        body: "M2 29l5-8 1-7 6-7 9-4h7l-4 8-7 3h5l-4 5-6 2h3l-3 3H8l-4 6Z",
        light: "M7 21l1-7 6-7 9-4h7L17 12Z",
        shade: "M2 29l5-8 10-9L30 3 12 20l-8 10Z",
    },
    learning: {
        body: "M2 6h7l7 4 7-4h7v19h-7l-7 4-7-4H2Z",
        light: "M2 6h7l7 4v15l-7-4H2Z",
        shade: "M16 25l7-4h7v4h-7l-7 4Z",
    },
    planning: {
        body: "m16 2 4 10 10 4-10 4-4 10-4-10-10-4 10-4Z",
        light: "M16 2v14l-4-4Z M2 16h14l-4 4Z M16 16l4-4 10 4Z",
        shade: "M16 16l4 4-4 10Z",
    },
    growth: {
        body: "M3 9h6l6 5 1 5 2-10 7-6h5l-2 10-8 6-3 1-3 10h-3l3-11-6-2-5-5Z",
        light: "M3 9h6l6 5 1 5Z M16 20l2-11 7-6h5Z",
        shade: "M16 20 30 3l-2 10-8 6Z",
    },
    safety: {
        body: "M16 2l12 5v10l-4 7-8 6-8-6-4-7V7Z",
        light: "M4 7l12-5v7l-7 3v6l-5-1Z",
        shade: "M16 9l7 3v6l-7 7Z M16 30l8-6 4-7V7l-5 5v6l-7 7Z",
    },
} satisfies Record<RoleSpecialty | "all" | "none", Cut>;

// Muted pigments are mixed with the current skin's text colour by RoleFace.
const PIGMENTS = ["#9a7861", "#a48e62", "#7d957b", "#588e89", "#708b9d", "#797d9d", "#9d8096", "#a37974"] as const;

function hashId(id: string): number {
    let hash = 2166136261;
    for (let i = 0; i < id.length; i++) {
        hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
    }
    return hash >>> 0;
}

// The four lots in a square, ordered back to front. Omitting a corner opens the silhouette.
// Centre the occupied volume so even a tall, asymmetric construction sits on the same baseline optically.
const LOTS = [[16, 0], [9, 4], [23, 4], [16, 8]] as const;

function columns(seed: number): Cut[] {
    const openCorner = (seed >>> 8) % 5; // 4 leaves all four lots occupied.
    const blocks = LOTS.flatMap(([x, y], i) => i === openCorner ? [] : [{ x, y, height: 4 + ((seed >>> (i * 2)) & 3) * 3 }]);
    const xs = blocks.map(({ x }) => x);
    const dx = 16 - (Math.min(...xs) + Math.max(...xs)) / 2;
    const top = Math.min(...blocks.map(({ y, height }) => y - height - 4));
    const bottom = Math.max(...blocks.map(({ y }) => y + 4));
    const dy = (32 - top - bottom) / 2;
    return blocks.map((block) => {
        const x = block.x + dx;
        const base = block.y + dy;
        const roof = base - block.height;
        return {
            body: `M${x} ${roof - 4}l7 4V${base}l-7 4-7-4V${roof}Z`,
            light: `M${x} ${roof - 4}l7 4-7 4-7-4Z`,
            shade: `M${x} ${roof + 4}l7-4V${base}l-7 4Z`,
        };
    });
}

export function roleMark(role: RoleLike) {
    const seed = hashId(role.id);
    const kind = role.id === FULL_ACCESS_ROLE ? "all" : role.id === NO_ACCOUNTS_ROLE ? "none" : roleSpecialty(role) ?? "columns";
    return {
        kind,
        cuts: kind === "columns" ? columns(seed >>> 3) : [CUTS[kind]],
        pigment: kind === "all" || kind === "none" ? "var(--color-muted)" : PIGMENTS[seed % PIGMENTS.length]!,
    };
}
