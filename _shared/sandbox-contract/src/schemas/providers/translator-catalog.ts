import { z } from "zod";

// CLIProxyAPI replaces its entire general catalog on a successful read, even dropping sections missing from the
// answer. Require the populated sections of its v8 registry. Pass through every model field and any new sections.
const Section = z
    .array(z.looseObject({ id: z.string().regex(/\S/u) }))
    .min(1)
    .refine((rows) => new Set(rows.map(({ id }) => id.trim())).size === rows.length);

export const TranslatorCatalogSchema = z.looseObject({
    claude: Section,
    gemini: Section,
    vertex: Section,
    aistudio: Section,
    "codex-free": Section,
    "codex-team": Section,
    "codex-plus": Section,
    "codex-pro": Section,
    copilot: Section,
    kimi: Section,
    antigravity: Section,
    xai: Section,
    meta: Section,
    "google-ultra": Section,
});
