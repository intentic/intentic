export const DEFAULT_CEILING_BYTES: number;
export const ceilingBytes: (env?: NodeJS.ProcessEnv) => number;
export const processTree: (root: number, procRoot?: string) => number[];
export const heldBytes: (pid: number, procRoot?: string) => number;
