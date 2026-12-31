# What was measured, and how

The figures on [intentic.dev/os](https://intentic.dev/os/), one laptop's, with what they leave out. The page has them from [os-measured.ts](../../../_site/site-content/src/machines/os-measured.ts); change both together.

The laptop is an ASUS ROG G731GV of 2019: an Intel i7-9750H with 12 threads, an NVIDIA RTX 2060, 16 GB of memory and a 1920×1080 screen. It ran Intentic OS 2026.12.31.946, a build of our own that can be traced.

## The start

One start on 31 December 2026, read from each process's start time in `/proc`, in seconds after the kernel's. The PC's firmware runs before that and is not in it.

| Seconds | What was there |
| --- | --- |
| 1.1 | The container engine and the screen's session |
| 2.6 | The first sandbox's container |
| 3.9 | The desktop app |
| 4.2 | The browser. Its first page follows within another 1.5 s |

## A game, alone and beside work

Xonotic 0.8.6 plays its own recording `the-big-keybench` full screen at 1920×1080 with `effects-ultra.cfg`, no sound and no wait for the screen: 35,534 pictures a run. Beside it, a second sandbox runs loops that do nothing but compute. The system's settings are as they come, with **Sandbox priority** off. The laptop's own screen shows 144 pictures a second.

| 31 December 2026 | Pictures a second | Slowest second |
| --- | --- | --- |
| Alone, seven runs | 372.4, 373.8, 373.8, 374.1, 374.1, 374.4, 374.7 | 160 |
| Beside 4 busy threads of 12, three runs | 319.6, 319.8, 331.0 | 133 |

Two more runs, begun while another was still ending, made 337.7 and 258.6 and are not counted.

**With nearly every thread busy the game can stop.** Beside twelve such loops, 11 of the 12 threads, two runs of three went down to less than one picture a second and stayed there until they were stopped: one with Sandbox priority off, one with it on **Full-screen windows**. The third, with it on, made 220.1. While it stands still the graphics card is idle, sway does nothing, and the game's driver waits 3.8 seconds in `DRM_IOCTL_SYNCOBJ_TIMELINE_WAIT` for each picture. Both stopped within their first 330 pictures. Later that day, with a TV on the NVIDIA card's HDMI port, three runs played for 27, 17 and 8 seconds and none stopped: a screen there has the card interrupt 30 times a second, which may be what frees it. The page does not say that a game runs beside a full processor.

## Memory

[limits.json](limits.json), which every release is held to: what each part takes with nobody at the PC, without the file cache. The part without the desktop leaves out everything of the `session`.

## Installing

Three installs in a row by the stick alone, on 26 December 2026, were online in 39 to 52 seconds.
