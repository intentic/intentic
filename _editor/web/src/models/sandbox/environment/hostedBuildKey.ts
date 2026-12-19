// The query a hosted sandbox's environment build status is kept under (features/sandbox/secrets/useHostedBuild.ts), named
// here so a watch outside the sandbox's features can ask for it again: capabilities' idleRebuildWatch.ts, once the sandbox
// has started a build of its own.
export const hostedBuildKey = (sandboxId: string): unknown[] => [`sandbox`, `build`, sandboxId];
