export interface KitFinding {
    /** `path:line` relative to the extension's root, or `intentic-extension.json`. */
    readonly at: string;
    readonly why: string;
}

/** The part of extension-api's surface.json the check reads: the names a bundle links, each to the version it arrived in. */
export interface SurfaceRecord {
    /** The extension API version the record is of. */
    readonly version: string;
    readonly since: {
        readonly uiKitExports: Readonly<Record<string, string>>;
        readonly moduleExports: Readonly<Record<string, string>>;
    };
}

/** What an extension's sources must change for the kit and API it builds against (check/extension.mjs). */
export declare const extensionFindings: (input: {
    readonly files: readonly { readonly path: string; readonly text: string }[];
    readonly manifest: { readonly engines?: { readonly intentic?: string } } | undefined;
    readonly surface: SurfaceRecord | undefined;
    /** extension-api's EXTENSION_WIRE. */
    readonly wire: readonly string[] | undefined;
}) => KitFinding[];
