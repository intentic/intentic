// Why Commit is held. Pinned: one reason at a time, the one the reader can act on first, and none exactly when the press
// would commit, since the button's grey, its hover and Ctrl+Enter's answer all read this.
import { commitBlocker, pressBlocker } from "./commitBlocker";

const clear = { conflicts: false, committing: [], discarding: false, targets: 1, landing: false };

it(`names the first thing in the way of a press, and nothing when there is none`, () => {
    expect(pressBlocker(clear)).toBeUndefined();
    expect(pressBlocker({ ...clear, conflicts: true, committing: [`root`] })).toContain(`Resolve the conflicts first`);
    // The rows of a commit under way are still listed, so it is said ahead of there being nothing to commit.
    expect(pressBlocker({ ...clear, committing: [`root`, `web`], targets: 0 })).toContain(`root, web`);
    expect(pressBlocker({ ...clear, targets: 0 })).toBe(`Nothing to commit.`);
    expect(pressBlocker({ ...clear, targets: 0, landing: true })).not.toBe(`Nothing to commit.`);
});

it(`asks for the message once nothing else stands in the way, and is silent when Commit would commit`, () => {
    const ready = { press: undefined, message: `fix: it`, busy: false };
    expect(commitBlocker(ready)).toBeUndefined();
    expect(commitBlocker({ ...ready, message: `  ` })).toBeDefined();
    expect(commitBlocker({ ...ready, busy: true })).toBeDefined();
    expect(commitBlocker({ ...ready, message: ``, press: `Nothing to commit.` })).toBe(`Nothing to commit.`);
});
