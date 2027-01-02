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

**With nearly every thread busy the game could stop.** On 31 December, beside twelve such loops, 11 of the 12 threads, two runs of three went down to less than one picture a second and stayed there until they were stopped. The third made 220.1. The card was idle, sway did nothing, and the game's driver waited 3.8 seconds in `DRM_IOCTL_SYNCOBJ_TIMELINE_WAIT` for each picture.

On 1 January 2027 a test build of NVIDIA's driver could switch [our patch](../kernel/nvidia/04-look-again-for-a-finished-picture.patch) off and on and counted what it found. Each run is a new start of the game beside twelve loops, with no TV: the port was told to be empty (`echo off` to its `status` in `/sys/class/drm`), and for the patch as it ships the cable was out.

| | Runs | The card sent no interrupt at all | Of those, the game froze |
| --- | --- | --- | --- |
| NVIDIA's own way, 40 seconds | 8 | 2 | 2 |
| With the patch, 50 seconds | 8 | 1 | 0 |
| With the patch as it ships | 27 | 5 | 0 |

- The card had finished all 11 pictures that were given up after 5 seconds. Nobody had been told.
- In all six silent runs with the patch the game played on for the 45 or 50 seconds. In the one that was counted, the driver saw about 3,000 finished pictures by looking.
- Of the 27, 7 lasted 32 seconds, the 5 silent ones 45, and 15 were ended after 11, once the card had sent interrupts.
- Switched on under a frozen game, the patch had it going again within three seconds.
- Between runs the card sleeps, and of the eight silent runs seven were followed by one with interrupts. With a TV on the port it does not sleep, which fits the three runs of 31 December that did not freeze with one.

The page does not say that a game runs beside a full processor.

## A TV

The same laptop on a 3840×2160 TV, on the NVIDIA card's HDMI port, while the Intel chip draws. What the card shows is read at each refresh. This is not on the page.

On 1 January 2027, after the TV was plugged in beside a sleeping card, it showed one picture every 5.0 seconds. Sway spent each of them in `DRM_NVIDIA_SEMSURF_FENCE_WAIT`: the TV's picture waits for the Intel chip's, and the card never said that it had stopped for that. [Two](../kernel/nvidia/04-look-again-for-a-finished-picture.patch) [patches](../kernel/nvidia/06-hear-the-card-after-it-slept.patch) answer that, and what they add has not been tried on that laptop yet.

At 29.97 Hz a made-up mouse moves right at 800 points a second for 5 seconds:

| 1 January 2027 | Pointer drawn into the picture | [Our patch](../nix/wlroots-second-card.patch): the card's own pointer |
| --- | --- | --- |
| Places shown, of 150 refreshes | 149 to 150 | 149 to 150 |
| Longest time in one place | 53 ms | 53 ms |
| The same beside 11 busy programs | 47 ms | 36 ms |
| NVIDIA card busy while the hand moves | 22 to 27% | 0% |
| Copied into it | 893 to 1028 MB/s | nothing |
| sway, of one thread | 29% | 5% |

So that patch takes the work away and not the steps: those are the TV's 30 refreshes a second.

At 60 Hz with halved colours, a window of 1200×700 moves for 4 seconds:

| 1 January 2027 | Before | [Without the wait](../nix/wlroots-leave.patch) |
| --- | --- | --- |
| New pictures, of 240 refreshes | about 120 | 240 |
| The same beside 11 busy programs | about 120 | 223 to 240 |
| A window as large as the screen | not measured | 239 to 240 |
| A program of the Intel chip that fills the screen, with vsync | not measured | 237 |
| sway, of one thread | 87% | 6% |
| Places of the pointer, of 300 refreshes | 297 to 300 | 300 |

The right column is from a driver that was made to believe in the TV, by the data the TV had sent before: the card does all its work, and only the cable is missing. NVIDIA card with a still screen: 28 W when it draws each refresh, and 10 W now that it leaves out [those that change nothing](../kernel/nvidia/05-say-when-a-drawn-picture-is-done.patch).

## Sound

Measured with tones and made-up speech and films in the image's own PipeWire 1.6.12, not by ear and not on a speaker. This is not on the page.

| 31 December 2026 | Before | Now |
| --- | --- | --- |
| Music at 44.1 kHz on a 48 kHz output: lost at 19 and 20 kHz | 0.6 and 3 dB | nothing |
| The same, false tones | -81 dB | -160 dB |
| What that costs of one processor (Core Ultra 9 275HX) | 0.12% | 0.24% |
| The same in a sandbox's own sound server: lost at 18 and 20 kHz | 2.7 and 8.6 dB | nothing |
| The same, false tones | -44 to -63 dB | below -129 dB |
| A very quiet tone (-88 dB) in 16 bits, false tones | -105 dB | -122 dB or less |
| Threads of the sound server that go before others, on the laptop above | none | not measured yet |

With nothing on, what comes out is what was sent, to the bit. With something on:

- **Even loudness** on a made-up film: from the quietest scene to the loudest 26 dB before and 11 after. Speech rose from -32 to between -20 and -25 LUFS, explosions fell from -5 to -14.
- **Surround sound** on headphones: each band within about 1 dB of the original, and as loud within 0.6 dB. The room is 6.4 dB below the sound itself and gone after 40 ms. Chromium's six channels each came from their own side.
- The limiter lets nothing past -0.3 dB, between two samples too, and is 5.1 ms late. All of it takes under 1% of one processor.

On 1 January 2027 the laptop's own microphone heard its own speakers, left and right. Until then it was turned up all the way, which in this laptop is 60 dB, and recorded noise. A microphone nobody has set now starts at 30 dB at most ([the patch](../nix/wireplumber-microphone.patch)).

| The laptop's microphone | At 60 dB, as before | At 30 dB, as it starts now |
| --- | --- | --- |
| A quiet room | -3 to -6 dBFS | -37 to -41 dBFS |
| Three tones from its speakers, samples cut off | 13 to 52% | none |

The same evening, heard by that microphone: a TV on HDMI and a Bluetooth speaker, each played three tones, all clear. In a Discord voice channel, from a sandbox, the ping was 14 ms and nothing was lost.

## Microphone and camera

Measured in a virtual machine of 4 processors, with a microphone and a camera that only exist as programs ([call.c](call.c)): each beep and each picture says when it was made. So a real microphone's and a real webcam's own delay, and the room's echo, are not in it. This is not on the page.

| 1 January 2027 | Microphone | Camera |
| --- | --- | --- |
| Until a program in a sandbox has it, over 20 seconds | 44 to 63 ms, half of them by 54 | 1 to 5 ms |
| The same, a program of the PC's own | 44 to 84 ms | not measured |
| The same in a call in the sandbox's Chromium or Electron, for X11 and for Wayland | not measured | 2 to 9 ms |
| Pictures a second, of 30 | | 30, every second |
| Ended by a press in the bar, four times | 12 to 42 ms | the same |

- Nearly all of the microphone's delay is the PC's sound server at work. It takes sound in pieces of 21 ms in a virtual machine and of 11 ms on a PC. Outside a virtual machine, in a bench with such short pieces, it was 31 ms with our way and 34 ms with the PC's own recorder.
- In the published sandbox with this tree's server Chromium, Electron 45, OBS 30.2, ffmpeg, and a Windows program in Wine 10 found both by themselves, or had them in their list, and recorded at 30 pictures a second with sound.
- The camera takes one program at a time, as a real one does.

## Laptops with a camera of their own

Counted on 1 January 2027 from [linux-hardware.org's device lists](https://github.com/linuxhw/LsPCI), whose newest are of January 2025, and not tried on any of them. A list says that a laptop has a receiver and not which sensor is on it. That is from the same PCs' [kernel logs](https://github.com/linuxhw/Dmesg), which end in May 2023, and for later models from what their owners pasted into reports on GitHub. What one PC of a model has, all of that model are taken to have.

| PCs by receiver | All | A camera on USB after all | Sensor with a driver | Sensor without | Not known |
| --- | --- | --- | --- | --- | --- |
| IPU6 and IPU7, Tiger Lake to Lunar Lake | 1008 | 72 | 491 | 54 | 391 |
| IPU3, tablets of 2015 to 2021 | 1001 | 24 | 672 | 69 | 236 |
| Ice Lake, whose receiver has no driver on any Linux | 143 | 56 | 0 | 87 | 0 |

- So of the laptops since Tiger Lake whose sensor is known, 9 in 10 should have a camera now: Dell XPS 13 (9315, 9320, 9340) and 14 (9440), Latitude 7440 and 7450, Precision 5480 and 5680, ThinkPad X1 Carbon Gen 10 and 12, Acer Swift 3 (SF314-512 and SF314-71), HP Spectre and Envy x360 of 2022, Samsung Galaxy Book3 and Book4.
- Still without: Surface Pro 9, Intel's NUC laptop LAPBC710, Lenovo IdeaPad Duet 5, ASUS BR1100F, HP's 11-inch tablets, Surface Laptop 1 and 2, and with Ice Lake Surface Pro 7 and Surface Book 3.
- The way from the sensor is measured in a virtual machine of 4 processors, with the kernel's made-up sensors of 1932×1092. They give 10 pictures a second, of which 7 to 9 arrive in a page and in an app of a sandbox, at 1280×720. The sensor is off 1.2 seconds after the last look.
- On the disk and in the download the drivers, their firmware and libcamera are 7 MB more. In memory a PC without such a camera has 2 MB more of kernel and 2.6 MB less of sound server, which loaded libcamera for nobody before. With such a camera it is 10 MB more while nobody looks.
- Laptops with AMD's ISP4 came after these lists. The kernel knows one sensor of theirs, OV05C10 by the name `OMNI5C10`.

## Sleep, and the way down

On the laptop, 1 January 2027: it slept (S3) for 55 seconds, its own clock woke it, and Wi-Fi was back 5 seconds later. The sandbox it is connected to saw it again after 75.

On the way down the disk is closed 3 seconds after the stop begins, 1.1 of them spent on programs that are slow to end. Before that day it did not wait for those, and each start had to repair the disk's journal. Nothing was lost by it.

## Memory

[limits.json](limits.json), which every release is held to: what each part takes with nobody at the PC, without the file cache. The part without the desktop leaves out everything of the `session`.

## ARM

The server build for arm64 on 1 January 2027, in QEMU's `virt` machine emulated on an x86-64 PC of 24 threads, so a real one is faster. Nobody has started it on a real ARM machine yet.

- From the firmware to a shell: 4 to 5 seconds. To a running engine: 10.5 by the machine's own clock.
- An install was usable after 6 seconds, and the stick could come out after 18.
- `stick`, `disk`, `keys`, `update`, `bad`, `dead`, `closed` and `programs` passed, in 1 to 5 minutes each. So did `sandbox`, with a trusted one and the arm64 image everybody gets, in 21. Kata's microVMs were not tried: an emulated machine has no KVM.
- The two kernels' `.config` side by side showed what the driver comparison cannot: outside drivers, 87 options of the x86-64 one were missing. The 29 a server needs are in [arm64.config](../kernel/arm64.config) now, among them groups on the network, a second table of routes and the restart of a hung processor. They come from Linux's defaults for a PC, and that file starts from none.

## Installing

Three installs in a row by the stick alone, on 26 December 2026, were online in 39 to 52 seconds.
