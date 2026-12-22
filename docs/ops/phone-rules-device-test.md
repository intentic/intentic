# Phone rules: what a physical phone still has to show

A checklist for one Pixel and one Samsung, of what an emulator cannot settle about [the phone's half of phone rules](../../_devices/android/README.md#rules-on-this-phone).

An emulator running Android 16 has already shown the rest: suspending an app and lifting it on time, in airplane mode, over a restart and after a power cut; losing power in the middle of accepting and of releasing; every refusal on a managed phone; all three ways of letting go; apps closed for a while by an agent, announced, closed and opened with no connection; and both Intentic apps kept on a phone the chat app manages, their services switched back on by themselves. It has no Google services, no maker's battery manager, no real feeds, and a processor that never sleeps. That is what is left.

Use phones that can be wiped. Do the whole list on both, and write down the model, Android version and security patch.

## Setting up

1. Reset the phone. Skip every account during setup: Android refuses an owner once there is one.
2. Install the chat app's direct build and run the commands in [the phones extension](../../_extensions/phones/README.md#setting-up-a-managed-phone). Each answers without an error. On the Samsung, note whether Secure Folder or a second user has to be removed first. Do one of the two phones with Intentic Device instead.
3. Sign in and connect it from "Agent on this phone". On one phone leave the `pm grant` command out and switch "intentic rules" on under Settings, Accessibility: an app that did not come from a store needs App info ▸ ⋮ ▸ Allow restricted settings first. On the Samsung the service is under Installed apps.
4. Send a managed policy and accept it on the phone. Only then add the Google account, and check that adding it works.
5. **Before anything else, let the phone go once** with the recovery code in airplane mode, and set it up again. `adb shell dpm list-owners` answers `no owners`.

## Hearing the scroll

A streak is only as good as what an app tells Android. Set a streak of 2 minutes that only reports, scroll each of these for 3 minutes, and note whether `rule_met` came.

- [ ] Instagram: feed, and Reels
- [ ] TikTok: For You
- [ ] YouTube: home, and Shorts
- [ ] Facebook, X, Reddit, Snapchat Spotlight
- [ ] Chrome, and Samsung Internet on the Samsung
- [ ] The opposite: 10 minutes of reading an article, of a chat with a lot of typing, and of a video that plays on its own must **not** meet it. Look out for apps that scroll by themselves.

An app that stays silent needs a limit, not a streak. Put its name in the README when one is found.

## Closing and opening on time

- [ ] A `hours` rule ends at 07:00 after a night unplugged and untouched. Android may bring the alarm up to an hour late on a sleeping phone. Pick it up at 07:01: the app opens at the first try.
- [ ] The same, with the phone restarted in the night and not unlocked. Android starts the app only after the first unlock, so an app whose rule ended stays closed until then, and opens within seconds after.
- [ ] A limit is met in the middle of a playing video, and in a full-screen game: the app closes and the reason is shown.
- [ ] An agent closes an app in 5 minutes for 30, and the phone goes into airplane mode at once: it is announced, closes and opens on time.
- [ ] A call comes in, and an emergency call is made, while every app but one is closed. Both work.
- [ ] The camera from the lock screen, and an alarm going off, behave as the rule says and nothing hangs.

## Staying alive

- [ ] Samsung: leave Battery ▸ Background usage limits as it comes, and use the phone for three days. The "Managed by" notice stays, the listening service stays on, and the sandbox hears from the phone at least every few hours. Then do it with the app put in Deep sleeping apps, if Samsung lets you.
- [ ] Pixel: three days with Battery Saver and Adaptive Battery on.
- [ ] The hourly check-in: how long the longest silence was, on both.
- [ ] A system update installs, and the rules hold after it.
- [ ] An update of the Intentic app installs, and the listening service is still on after it.

## Getting around it

- [ ] Uninstall and Force stop are grey in App info. So is Clear storage.
- [ ] Holding the power button gives no safe mode. Volume keys during a restart give none either.
- [ ] Settings refuses a factory reset, another user, and the date. On the Samsung also try Secure Folder, Dual Messenger, and Reset under General management.
- [ ] A reset from the recovery menu works, and the sandbox reports the phone silent after 12 hours. Note whether the phone asks for the old Google account afterwards.
- [ ] A limited app in split screen, in a pop-up view (Samsung) and as a floating picture, with the other app touched: how much of it is counted.
- [ ] With the `pm grant` command run: the listening and the touch service are switched off in Settings, and are on again within a minute.
- [ ] Without it, the listening service is switched off: apps under a limit or a streak close within seconds, the sandbox is told, and both are undone when it is on again.

## Letting go

After each: every app opens, Settings refuses nothing, `dpm list-owners` says `no owners`, and the automatic clock is as it was before.

- [ ] Management switched off in the sandbox.
- [ ] The phone's card unpaired after that, or its access revoked.
- [ ] The recovery code, in airplane mode. Five wrong ones first: the wait grows.
- [ ] The recovery code while the phone is restarting right after it was typed: whatever was cut short is finished once the phone is unlocked.
