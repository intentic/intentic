# recovery

What the editor does when the platform is down, or has forgotten an account's sandboxes: it opens them from what this device remembers, and lets the platform take back the ones it lost.

## Rules

- The device remembers sandboxes, never their tokens.
- A platform list that lacks a sandbox does not make the device forget it. It is dropped when the platform says it was deleted or is someone else's, when its owner deletes it, after a month missing, or on sign-out.
- An empty list is not a new account while this device remembers sandboxes of it: go to `/recover`, not onboarding.

## Key files

- [client/directory/deviceDirectory.ts](../../../client/directory/deviceDirectory.ts): what the device remembers, and the merge every list goes through.
- [directMode.ts](directMode.ts): opening a sandbox without the platform.
- [useRecovery.ts](useRecovery.ts): the Reconnect steps.
- [ownCopy.ts](ownCopy.ts): falling back to the editor copy the sandbox serves.
