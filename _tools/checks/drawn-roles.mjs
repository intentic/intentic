// The editor's own sources, held to ONE LOOK PER ROLE: what a role is and how one is told is
// _shared/extension-ui/check/drawn-roles.mjs, which extensions are held to as well (check/extension.mjs, through
// extension-kit.mjs here and `intentic-kit-check` in a repository of an extension's own).
import { drawnRoles, isPicture } from "../../_shared/extension-ui/check/drawn-roles.mjs";

// `passwords` is a page the desktop app mounts, not an extension: no manifest, so extension-kit never reads it.
const SURFACES = /^(?:_editor\/(?:web|ui|desktop-app|share-viewer)|_extensions\/passwords)\/src\/.*\.(?:vue|ts)$/u;
const DRAWS_THEM = /(?:\.test\.ts|\/lib\/(?:ui|tone)\.ts|\/forms\/(?:Checkbox|ToggleSwitch)\.vue|\/explainerAtoms\.ts|\/components\/hint\/.*|\/DesignKit\w*\.vue)$/u;

export const rules = [
    {
        id: "drawn-roles",
        subjects: (path) => SURFACES.test(path) && !DRAWS_THEM.test(path) && !isPicture(path),
        comments: `markup`,
        tagged: /\.vue$/u,
        idle: true,
        sort: true,
        find: (_text, path, { code }) => drawnRoles(path, code),
        heading:
            "A role the kit draws, spelled out by hand (use what it names, so the next change to the kit reaches it; a thing that only looks like one says what it is in an `allow(drawn-roles): <reason>` comment above it)",
    },
];
