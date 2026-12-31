export interface WorkspacePackage {
    readonly name: string;
    readonly dir: string;
    readonly pkg: { readonly name: string; readonly scripts?: Readonly<Record<string, string>> };
}
export const root: string;
export const packages: readonly WorkspacePackage[];
export const byName: ReadonlyMap<string, WorkspacePackage>;
export const sourceOf: (file: string, specifier: string) => string | undefined;
