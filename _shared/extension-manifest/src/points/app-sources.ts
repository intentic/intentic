import { z } from "zod";
import type { ContributionPoint } from "../contribution-point.js";

// (2026-12-21) AN APP SOURCE: this extension's backend offers programs with a window for the core Apps view, beside the
// sandbox's own Linux apps and the owner's computers (sandbox-contract schemas/native-apps.ts). It answers the view's one
// read and every press on what it offered (`api.apps.serve`), reached from the daemon alone through a door of the backend
// host. intentic.windows-apps is the first: Windows builds in Wine, Proton or a VM.

export const AppSourceDeclarationSchema = z
    .object({
        label: z
            .string()
            .min(1)
            .max(40)
            .describe('How the catalog names what you bring, in a few words: "Windows apps".'),
        files: z
            .array(z.string().regex(/^\.[a-z0-9]{1,8}$/, "a file type is lowercase with its dot: .exe"))
            .max(12)
            .optional()
            .describe('The kinds of file you install from, lowercase with the dot: [".exe", ".msi"]. Install from a file hands you these. None when absent.'),
    })
    .meta({ power: { key: "app-source", sentence: 'its backend installs and opens "${label}" in the Apps view' } });
export type AppSourceDeclaration = z.infer<typeof AppSourceDeclarationSchema>;

export const appSourcesPoint = {
    name: "appSources",
    description:
        "Programs with a window that your backend offers in the Apps view: its catalog, how each would run in the sandbox, what you installed, and installs under way. Your backend answers the view's read and every press on what you offered (`api.apps.serve(handlers)`); the sandbox merges your answer with its own Linux apps and the owner's computers. Needs a `server` bundle.",
    schema: AppSourceDeclarationSchema,
} as const satisfies ContributionPoint;
