// Types of vendor-packages.mjs, for the daemon that reads the same table.

export declare const VENDOR_ARCH: "amd64";
export declare const VENDOR_PACKAGES: Readonly<Record<string, object>>;
export declare const vendorOf: (name: string) => object | undefined;
export declare const vendorBuildsFor: (name: string, arch: string) => boolean;
export declare const vendorFiles: (name: string) => string[];
export declare const urlSteps: (name: string) => string[];
export declare const repositorySteps: (name: string) => string[];
export declare const debPath: (name: string) => string;
export declare const installTargets: (name: string) => string[];
export declare const fetchSteps: (name: string) => string[];
