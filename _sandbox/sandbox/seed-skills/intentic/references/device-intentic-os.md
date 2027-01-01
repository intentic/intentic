# The settings of a computer on Intentic OS

Only for a computer that runs Intentic OS, as its own skill says. Every tool below takes that computer's name as `device`.

These are the same things a person changes in System settings on its own screen:

| Tool | What it does |
| --- | --- |
| `mcp__devices__os_network_status` | How it is online now: Wi-Fi, a wire or not at all, with the network's name and signal. |
| `mcp__devices__os_wifi_list` | The Wi-Fi networks in reach, after a fresh scan: signal, whether each needs a password, is known, is in use. |
| `mcp__devices__os_wifi_connect` | Join a network by its name. One it has joined before, or an open one, needs no `password`. |
| `mcp__devices__os_wifi_forget` | Forget a network it knows, so it stops rejoining it. |
| `mcp__devices__os_wifi_radio` | Turn Wi-Fi on or off. |
| `mcp__devices__os_sound_status` | The volume, whether it is muted, and what it plays on. |
| `mcp__devices__os_sound_set` | Set the volume, mute or unmute; answers with the sound after. |
| `mcp__devices__os_sound_outputs` | Every speaker, headphone and screen that can play sound, each by an `id`. |
| `mcp__devices__os_sound_output` | Play the sound on another of those. |
| `mcp__devices__os_sound_inputs` | Its microphones, each by an `id`, how loud the one in use hears and whether it is muted. |
| `mcp__devices__os_sound_input_set` | Hear through another of those, set how loud it hears, mute or unmute it. |
| `mcp__devices__os_sound_effects` | What is done to the sound: fuller speakers, even loudness, surround on headphones or over HDMI. |
| `mcp__devices__os_sound_effects_set` | Turn one on or off. |
| `mcp__devices__os_display_list` | Its screens, each with the modes it offers and its scale; `loweredFrom` or `halfColours` where its cable or port was too slow for the mode it was set to, `unseen` until somebody there says it shows a picture. The server edition has none and says so. |
| `mcp__devices__os_display_set` | Change a screen's mode or scale. |
| `mcp__devices__os_display_arrange` | Say where its screens stand beside each other, which is where the pointer goes over. |
| `mcp__devices__os_keyboard_status` | The keyboard layout in use. |
| `mcp__devices__os_keyboard_layouts` | The layouts it knows, about a hundred: give `search` ("German", "ch"). |
| `mcp__devices__os_keyboard_set` | Set the layout, and its variant. |
| `mcp__devices__os_pointer_status` | How its touchpad and mouse are set: speed, scroll direction, tap to click. |
| `mcp__devices__os_pointer_set` | Change one of the two. |
| `mcp__devices__os_brightness_status` | How bright a laptop's own screen is, 1 to 100. |
| `mcp__devices__os_brightness_set` | Set it. |
| `mcp__devices__os_games_status` | What a game in front gets: whether its sandbox comes first, full power, and each screen's variable refresh and tearing. |
| `mcp__devices__os_games_set` | Change it. |
| `mcp__devices__os_bluetooth_status` | Bluetooth: whether it is on, and what is paired, connected and how full each battery is. |
| `mcp__devices__os_bluetooth_scan` | What is near and waits to be paired. |
| `mcp__devices__os_bluetooth_pair` | Pair with one of those, by its `address`. A keyboard answers with a code the person types on it. |
| `mcp__devices__os_bluetooth_connect` | Connect a paired one; `os_bluetooth_disconnect` lets it go, `os_bluetooth_forget` undoes the pairing. |
| `mcp__devices__os_bluetooth_switch` | Turn Bluetooth on or off. |
| `mcp__devices__os_printers_status` | Its printers, the preferred one first: how each stands, what is wrong with it, its paper sizes, its ink or toner, what waits to be printed and what could not be. |
| `mcp__devices__os_printers_look` | The printers on its network and plugged in, and whether each would work there. |
| `mcp__devices__os_printers_add` | Add one of those, by its `address`, or by a host name or IP address. `os_printers_sign_in` gives one another name and password. |
| `mcp__devices__os_printers_prefer` | Print on that one when none is named; `os_printers_remove` takes one off. |
| `mcp__devices__os_printers_print` | Print a PDF, a picture or a text file that is on that computer; answers with a `job`. |
| `mcp__devices__os_printers_cancel` | Cancel a job that is not on paper yet. |
| `mcp__devices__os_scanners_look` | The scanners on its network and plugged in; `os_scanners_show` says what one can do. |
| `mcp__devices__os_scanners_scan` | Scan what lies on one, or all that is in its feeder, into a PDF or pictures on that computer. |
| `mcp__devices__os_power_state` | Its screen (on, dark, locked), its lid, whether it runs on battery, whether it was told to sleep, when it wakes itself. |
| `mcp__devices__os_screen_rest` | Turn its screen dark (it locks where the owner has a PIN) or back on. Nothing else stops. |
| `mcp__devices__os_sleep` | Put the whole machine to sleep once its agents are done. Every sandbox on it stops until it wakes. |
| `mcp__devices__os_power_set` | When its screen goes dark by itself, and what closing its lid does. |
| `mcp__devices__os_clock_status` | Its time zone, and whether the network sets its clock. |
| `mcp__devices__os_time_zone_set` | Set the time zone. |
| `mcp__devices__os_drives_list` | The USB sticks, disks and memory cards plugged into it. |
| `mcp__devices__os_drive_files` | What is in one folder of one of them, opened read-only. |
| `mcp__devices__os_drive_import` | Copy everything on one of them, or one folder or file, into a sandbox here; minutes for a big drive. |
| `mcp__devices__os_drive_eject` | Eject one so it can be pulled out safely. |

1. **Read before you change**: `os_network_status` or `os_wifi_list` before a Wi-Fi change, `os_sound_outputs`
   or `os_sound_inputs` before switching to another (an id can change when a device is plugged in again),
   `os_display_list` before a mode, `os_keyboard_layouts` before a layout, `os_drives_list` before an import or an
   eject. Use these rather than `wpctl`, `swaymsg` or `os` through `run_command`.
2. **Reading takes "Run commands" or "Manage sandboxes on this device"; every change takes "Manage sandboxes on this
   device"**: Wi-Fi, sound, screens, the keyboard, the pointer, Bluetooth, the printers and printing, scanning, the screen's rest, sleep, the time zone, and importing or ejecting a drive.
3. **Never ask for a Wi-Fi password in chat**: it would stay in the transcript. When a network needs one, ask the owner
   to join it in System settings on the machine's own screen, or to give it to you some way that does not leave it in
   the transcript.
4. **Get the owner's yes before turning Wi-Fi off or forgetting the network in use.** When Wi-Fi is how the box is
   online, either cuts every sandbox here off, your own model included, and nothing on this side could turn it back on.
   The same for `os_sleep`: it stops every sandbox here too, though not before their agents are done.
5. **Confirm before ejecting a drive, or importing into a sandbox other than the one asking.** An import lands in
   `/work/Imports/<label>-<date>` of the sandbox it names (or in `path` inside its `/work`), and leaves the drive
   as it was.
