// Types of vendor-packages.mjs, for the daemon that reads the same recipes.

import type { VendorPackage } from "@intentic/sandbox-contract/schemas/app-recipe";

export declare const vendorOf: (name: string) => VendorPackage | undefined;
export declare const vendorBuildsFor: (name: string, arch: string) => boolean;
export declare const vendorFiles: (name: string) => string[];
export declare const urlSteps: (name: string) => string[];
export declare const repositorySteps: (name: string) => string[];
export declare const debPath: (name: string) => string;
export declare const installTargets: (name: string) => string[];
export declare const fetchSteps: (name: string) => string[];
