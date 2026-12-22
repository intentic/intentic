// The query a hosted sandbox's environment build status is kept under (features/sandbox/secrets/useHostedBuild.ts), named
// here so a watch outside the sandbox's features can ask for it again: capabilities' idleRebuildWatch.ts, once the sandbox
// has started a build of its own.
export const hostedBuildKey = (sandboxId: string): unknown[] => [`sandbox`, `build`, sandboxId];

// How long after a build finishes its swap is still the explanation: the platform places a machine on the image first,
// where a swap on the owner's computer takes half a minute. The run following it waits as long (useHostedBuild.ts).
export const SWAP_WINDOW_MS = 5 * 60_000;
