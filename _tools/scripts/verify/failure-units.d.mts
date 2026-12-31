export interface JunitCase {
    readonly file: string;
    readonly name: string;
    readonly seconds: number;
    readonly failed: boolean;
    readonly skipped: boolean;
}
export const junitCases: (xml: string) => JunitCase[];
export const junitFile: (dir: string, packageName: string, kind: string) => string;
export const SOURCE_CONDITION: string;
