import { MODEL_ROLE_ID_MAX } from "@intentic/extension-manifest";

// THE ID OF A JOB NAMED AFTER SOMETHING THE OWNER MADE: an automation (`automation-<id>`), a role (`role-<id>`). A job's id
// is lowercase words joined by dashes, at most MODEL_ROLE_ID_MAX long (model-roles.ts ModelRoleSchema); the owner's ids
// may be wider (capitals, underscores, sixty characters), so one that is not such words already, or is too long, keeps a
// shortened slug and a digest of its whole id, which keeps it its own. Stored ids are made here, so the shape may not change.

const JOB_WORDS = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SLUG_KEPT = 20;

// FNV-1a over the id's UTF-16 units, in base 36: short, stable on every runtime, and no crypto module needed in a browser.
const digestOf = (text: string): string => {
    let hash = 0x81_1c_9d_c5;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01_00_01_93) >>> 0;
    }
    return hash.toString(36);
};

export const jobIdFor = (prefix: string, id: string): string => {
    if (JOB_WORDS.test(id) && prefix.length + id.length <= MODEL_ROLE_ID_MAX) {
        return `${prefix}${id}`;
    }
    const slug = id
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, "-")
        .slice(0, SLUG_KEPT)
        .replaceAll(/^-+|-+$/gu, "");
    return `${prefix}${slug === "" ? "" : `${slug}-`}${digestOf(id)}`;
};
