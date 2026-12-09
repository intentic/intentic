/* WHICH TOKEN A RUNNER'S TURN WAS REFUSED ON. A turn on a runner borrows this sandbox's Claude token through the
   credential door. It no longer holds the token here against rotation: the runner's gateway sends the token last lent
   in place of the one its turn started with, and asks the re-mint door for its successor once the API refuses it
   (privacy/gateway/current-credential.ts). What is kept is the token last lent to each runner per account, which a turn
   refused there anyway was holding, for the auth re-run to supersede (held-turns/remote-failure.ts). */

// The access token last lent to each runner, per account.
const lent = new Map<string, Map<string, string>>();

/** The credential door lent `token` of Claude account `account` to `runnerId`. */
export const lentToRunner = (runnerId: string, account: string, token: string): void => {
    let accounts = lent.get(runnerId);
    if (accounts === undefined) {
        accounts = new Map();
        lent.set(runnerId, accounts);
    }
    accounts.set(account, token);
};

/** The token last lent to `runnerId` for `account`, which a turn refused there was holding; undefined if none was. */
export const lastLentToRunner = (runnerId: string, account: string): string | undefined => lent.get(runnerId)?.get(account);
