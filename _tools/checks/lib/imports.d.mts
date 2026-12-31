export interface Import {
    readonly specifier: string;
    readonly typeOnly: boolean;
    readonly dynamic: boolean;
    readonly line: number;
}
export const importsOf: (text: string) => Import[];
