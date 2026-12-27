# Test phone rules on a physical phone

What an emulator cannot show: run on one Pixel and one Samsung that can be wiped. Write down model, Android version and security patch.

## Set up

1. Reset the phone and skip every account: Android refuses an owner once one exists.
2. Install the app and run the commands in [the phones extension](../../_extensions/phones/README.md#managed-phone). On one phone use Intentic Device.
3. Connect from **Agent on this phone**, accept a managed policy, then add the Google account.
4. First, release it with the recovery code in airplane mode. `adb shell dpm list-owners` answers `no owners`. Set it up again.

## Check

- A scroll rule of 2 minutes is met after 3 minutes in Instagram, Reels, TikTok, YouTube and Shorts, Facebook, X, Reddit, Snapchat Spotlight, Chrome and Samsung Internet. Note apps that stay silent.
- It is not met by 10 minutes of reading, typing a chat or an autoplaying video.
- A rule ending at 07:00 ends by 07:01 after a night unplugged, and after a restart once unlocked.
- A limit met during a video or full-screen game closes the app and says why.
- An agent's close (in 5 minutes, for 30) happens on time in airplane mode.
- Calls, emergency calls, the lock screen camera and alarms still work while apps are closed.
- After three days with battery savers on, the service is still on and the sandbox hears from the phone every few hours.
- Rules hold after a system update and an app update.
- Uninstall, Force stop, Clear storage, safe mode, factory reset, another user and changing the date are all refused. On Samsung also try Secure Folder and Dual Messenger.
- A recovery-menu reset works, and the sandbox reports silence after 12 hours.
- Note how split screen, pop-up view and picture-in-picture count.

## Installing apps

On an unmanaged phone, pair **Install and debug apps**, first with a wrong code.

- A new app asks, its next build does not. A crash is read back.
- It works after a restart; a new Wi-Fi asks first.
- Once Android forgets Intentic, a call says to set up again.

## Its screen in the editor

- With **Smooth video** the picture is sharp and keeps up while a page scrolls, on the phone's own video encoder. Note its frame rate from the connection badge.
- Typing lands in a chat app, a browser and a password field, on Android 13 or later. Enter sends where the phone's keyboard would.
- **Wake** lights a locked phone. Note what its lock screen shows and takes.
- Turning the phone, a call and locking it each leave a picture or say why there is none.

## Let go

Test each: management off in the sandbox, unpairing the card, and the recovery code offline (five wrong ones first). Afterwards every app opens and `dpm list-owners` says `no owners`.
