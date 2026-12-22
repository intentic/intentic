# cast-win

The Windows platform for cast-core: each monitor captured with DXGI Desktop Duplication and kept on the GPU for NVENC or Media Foundation's hardware encoder, openh264 where neither passes, SendInput, the clipboard, the pointer's shape and the computer's sound (what it plays, its microphone, one program's sound).

## Key files

- [src/capture.rs](src/capture.rs) — desktop duplication of one monitor, its damage, the GPU and memory sinks, losing and
  regaining the desktop.
- [src/select.rs](src/select.rs) — which encoder a monitor is sent with, each proven by a self-test on its GPU first.
- [src/nvenc.rs](src/nvenc.rs) — NVIDIA's encoder on D3D11, reading the captured textures in place.
- [src/mft.rs](src/mft.rs) — Media Foundation's hardware H.264 encoder (Quick Sync, AMD) on the same device.
- [src/input.rs](src/input.rs) — SendInput: DOM keys and codes, Unicode text, the pointer over the virtual desktop.
- [src/screen.rs](src/screen.rs) — one monitor put together: what intentic-remoted's Windows platform opens.
- [src/session.rs](src/session.rs) — why a desktop cannot be captured now, and each screen's capture status.
- [src/helper/mod.rs](src/helper/mod.rs) — the SYSTEM helper that sees the secure desktop, and remoted's link to it.

On any other target the crate is empty, so castd's workspace still builds and tests on Linux. remoted's Windows build
links it (`_devices/remoted/src/media/windows.rs`).

## Capture

One monitor is one [`DxgiSource`](src/capture.rs) (cast-core's `ScreenSource`). The process is made per-monitor DPI aware
(v2) first, so every coordinate is a physical pixel and `DuplicateOutput1` is allowed; it asks for BGRA, so Windows
converts an HDR desktop, and `DuplicateOutput` is the fallback. Monitors are listed from DXGI joined with the display
configuration ([displays.rs](src/displays.rs)): a monitor's id hashes its EDID manufacturer and product, its connector's
kind and instance and its target id, so it is stable across reboots, a mode change and other monitors coming and going,
and its session is `screen-<id>`.

- **A thread and a device of the duplication's own.** `AcquireNextFrame` holds its D3D11 device's lock while it waits:
  measured on omen, a copy on that device waited 219-435 ms behind it on a still screen. So the duplication thread has a
  device nobody else uses, copies each frame's dirty and move rectangles into a mirror texture there and releases the
  frame at once; the mirror is shared (an NT handle, a keyed mutex orders the two devices) with the pipeline's device,
  where a copy now costs 0.12-0.37 ms to submit.
- **Frames on the GPU** (`Sink::Gpu`): the pipeline's frames are textures on the encoder's device and `fill` copies the
  damaged rows from the mirror on the GPU; the picture never reaches the CPU. The capture also fills CPU frames, read
  back for them, so openh264 can take a picture the hardware encoder cannot open at.
- **Another GPU** (an Optimus panel on the Intel iGPU, NVENC on the NVIDIA one): the damaged rows go through memory
  (staging readback on one, `UpdateSubresource` on the other). It works and is slow (below), so selection prefers the
  monitor's own GPU's encoder.
- **Frames in memory** (`Sink::Cpu`, openh264): the damaged rows are read back through a staging texture.
- **Losing it.** A mode change, a desktop switch and a GPU reset take duplication away (`DXGI_ERROR_ACCESS_LOST`,
  `DEVICE_REMOVED`): the thread duplicates again, and a new size, a monitor moved to another GPU or a reset device has the
  pipeline open a new capture. A monitor missing for 5 s ends the screen, its viewers told it was unplugged.
- **Why it cannot.** `E_ACCESSDENIED` means several things, so a refusal is explained by asking Windows
  ([session.rs](src/session.rs)), most specific first: this session is not the one on the screen (another user's is,
  or it was disconnected), the display is off (`GUID_CONSOLE_DISPLAY_STATE`, a power notification with a callback), a
  secure desktop takes input (the credential screen of a sign-in or a lock, a UAC prompt, Ctrl+Alt+Del: only SYSTEM may
  open it), or the session is locked. The picture is then a placeholder saying that, never the last frame frozen, and
  the screen's status (`{via, blocked, reason, error, since}`, `via` one of `dxgi`, `helper`, `gdi`, `placeholder`) says
  it too, which remoted puts in `/info` and `/stats`. The thread keeps trying every 250 ms and is back by itself once the
  cause goes. A display that goes off while frames are flowing (duplication then delivers nothing, so the last picture
  would read as live) is noticed after a second without frames, shown as off, and duplicated afresh the moment the
  notification says it is on.
- **GDI** ([gdi.rs](src/gdi.rs)) where duplication is not offered (`DXGI_ERROR_UNSUPPORTED`: Remote Desktop, some VMs,
  four duplications already) or is refused with nothing Windows says explaining it: BitBlt at 30 fps at most, damage
  found by comparing 64x32 tiles. It checks every 5 s whether duplication works again and hands back to it, and reports
  the display off when it is (it would read black). `CAST_WIN_CAPTURE=gdi` forces it.
- **The lock screen and admin prompts** ([helper/](src/helper/mod.rs)). Where intentic-remoted's Windows service is set
  up, a helper process runs as SYSTEM in the session on the screen, follows the input desktop onto the secure one and
  runs this same duplication thread there. remoted asks it for a monitor over a local pipe; the helper shares the
  mirror with remoted's pipeline device by an NT handle it duplicates into remoted's process, so a frame crosses the
  process boundary exactly as it crosses two devices in one process, and only rectangles, the pointer and statuses go
  down the pipe. remoted keeps everything else (the encoder, the viewers, the clipboard, the sound). Input goes the other
  way and is typed by the helper with SendInput wherever input goes (an elevated window included); a Delete pressed
  with Ctrl and Alt held becomes a secure attention sequence the service sends. While a monitor is duplicated and a
  secure desktop takes input, the helper draws a notice strip on it ([helper/notice.rs](src/helper/notice.rs)); which
  desktop takes input is asked every 500 ms while a monitor is duplicated, and not at all while none is. A screen
  on its own duplication that cannot see its desktop checks every 2 s whether a helper appeared and hands over. The
  service, its install and the pipe's access checks are remoted's ([src/service/](../../../../_devices/remoted/src/service/mod.rs)).
- While a capture runs, its thread asks Windows to keep the display on (`ES_DISPLAY_REQUIRED`), as a screen someone is
  watching should not go dark; the request ends with the thread and no power setting changes.

**The pointer** is never in the picture: duplication hands its shape over separately ([cursor.rs](src/cursor.rs)), and
it goes to viewers as cast-core's cursor message, a PNG and its hotspot. Colour shapes are reordered to RGBA;
monochrome (AND and XOR masks) and masked-colour shapes are painted as a browser can draw them, an inverting pixel
black with a white rim; the standard system cursors also carry their CSS keyword. A pointer hidden on this monitor
(typing, or on another monitor) is sent as `none`.

## Encoders

[select.rs](src/select.rs) picks per monitor, the first that passes its self-test (an IDR with SPS and PPS, deltas that
come straight back, a rate change that adds no keyframe, an IDR on demand; cast-core's test, with the pictures as
textures on the encoder's GPU). `CAST_WIN_ENCODER=nvenc|mf|openh264` asks for one.

1. **NVENC on the monitor's own GPU** ([nvenc.rs](src/nvenc.rs)): `nvEncodeAPI64.dll` opened at runtime, a session on the
   D3D11 device, the frames registered as `NV_ENC_BUFFER_FORMAT_ARGB` (the encoder converts to 4:2:0), P1 with the
   ultra-low-latency tuning, no B-frames, an infinite GOP with an IDR on demand, a rate change by
   `nvEncReconfigureEncoder` with neither a reset nor an IDR, castd's QP floor under the cap (paint-over lowers it).
   `CASTD_NVENC_PRESET=1..7` as castd's. The bindings ([src/generated/nvenc_sys.rs](src/generated/nvenc_sys.rs)) were
   made with cast-core's own bindgen setup from ffnvcodec 12.1's header.
2. **Media Foundation on the monitor's own GPU** ([mft.rs](src/mft.rs)): the adapter's hardware H.264 MFT (`MFTEnum2` with
   its LUID), a DXGI device manager, BGRA in where it takes ARGB32 (Intel's does) else NV12 converted by the GPU's video
   processor, low-latency mode, low-delay VBR or peak-constrained VBR, no B-frames, an IDR only when asked
   (`CODECAPI_AVEncVideoForceKeyFrame`). The mean bitrate alone moves under a peak set at the open: changing both at once
   made Intel's encoder start over with an IDR, either one alone did not (rog and omen). Not NVIDIA's own MFT: activating
   it failed on both laptops and left the driver refusing the next NVENC session in the process.
3. **NVENC on another GPU**, the rows crossing through memory.
4. **openh264** (cast-core's), reading the picture back.

H.264 High 4:4:4 is not used: browsers do not decode it, and paint-over sharpens text instead.

## Input, clipboard, sound

- **Input** ([input.rs](src/input.rs)), cast-core's `InputSink`: a character key types `key` on the key that types it on
  the focused window's layout (Shift pressed or lifted around it, Caps Lock allowed for), else as Unicode, which is also
  how an AltGr character goes, this viewer's Ctrl and Alt lifted around it; every other key goes as the scancode its
  DOM `code` names, E0 where the key has it (right modifiers, the keypad's Enter and divide, the navigation cluster,
  media and browser keys), so raw input sees what a keyboard sends; the keypad's keys stay the keypad's. `text` is
  Unicode, Enter and Tab as keys. The pointer is absolute over the virtual desktop, the monitor's origin added to the
  picture's point; buttons 1-5; the DOM `buttons` mask lets go of a button whose `up` was lost. Scrolling is the
  high-resolution wheel, 120 units per 100 CSS px at the monitor's scale, fractions carried by cast-core's
  `ScrollAcc`. Each viewer's keys and buttons are its own and are let go when it leaves. `BlockInput` is never used.
- **Clipboard** ([clipboard.rs](src/clipboard.rs)): text, `HTML Format` (its fragment) and an image (`PNG`, a DIB made
  into one), both ways; a copy made on the computer is heard as a clipboard format listener (`WM_CLIPBOARDUPDATE`),
  with the sequence number read every 250 ms only where Windows refuses the listener; our own write and a viewer's
  content read back are never sent out again.
- **Sound** ([audio/](src/audio/mod.rs)): cast-core's `AudioSource`, each one WASAPI in shared mode with Windows
  converting to 48 kHz stereo 16-bit. These are the sources intentic-remoted offers a sandbox (`output`, `mic`,
  `output:<endpoint>`, `mic:<endpoint>`, `app:<pid>`):
  - `Loopback`: what the default output device plays; `Loopback::of(id)` what one output plays, whichever is the
    default.
  - `Microphone`: the default microphone, or `Microphone::of(id)` one; a mono one is widened to stereo.
  - `ProcessLoopback::new(pid, mode)`: process loopback of one program and every process it started (`IncludeTree`, the
    source `app:<pid>`), or of everything except them (`ExcludeTree`, which keeps a sandbox from hearing its own speech
    played there). Windows 10 2004 (build 19041) and later, which `process_loopback_supported()` says: Microsoft
    documents 20348, OBS uses it from 19041. A target process that exits ends the capture.

  `Loopback::new` and `Microphone::new` follow the default device: when it goes (headphones unplugged) or another
  becomes the default (headphones plugged in, a microphone picked in Settings), the read fails and cast-core opens the
  source again on the new one. `of(id)` holds its device by Windows' endpoint id: its read fails when that device is
  removed or disabled, and so does every open until it is back. `endpoints(Flow::Render | Flow::Capture)` lists the
  active devices (Windows' id, name, whether it is the default), `sessions()` the programs with sound on the default
  output, one per process (pid, executable, display name, whether it plays now), and
  `default_device_label(Flow::Render | Flow::Capture)` the default device's name, None on a computer with no such
  device. The buffer is 100 ms unless `with_backlog_ms` asks for more, and `backlog_ns()` says what WASAPI gave; it is
  drained every 2 ms (process loopback when WASAPI signals a packet), so a 10 ms packet leaves about 12 ms after it
  played whatever its size. The screen's sound keeps 100 ms, a live viewer being better served by a short cut than by
  stale sound after a stall; remoted's hearing asks for two seconds (2026-12-02), so a capture thread a busy computer
  stops scheduling for a while reads the held sound late instead of losing it. Packets WASAPI flags
  `AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY` are counted (`discontinuities()`, the gap measured by the packets' capture
  times) and logged; one that follows a reader not draining for about the buffer's length is the buffer having run
  over, and the reader's timeline, knowing `backlog_ns`, measures that loss itself. A read waits up to 30 ms for a stream
  that was delivering a moment ago, so a late packet is not cut into silence; a quiet stream gives silence after 10 ms
  (loopback delivers nothing while nothing plays), and a packet no louder than ±1 is made silence (process loopback
  delivers a quiet program as such), so cast-core does not send either. cast-core encodes it with opus1 (libopus in
  Rust), since there is no libopus to link here.

  Measured on rog (2026-12-01, Windows 11 26300, Realtek output and microphone, `audioprobe --tone`, the probe playing a
  1 kHz tone at amplitude 100): the output heard it at 77, the probe's own tree (`IncludeTree`) at 93, everything but
  the probe (`ExcludeTree`) at 0; the microphone delivered 301 reads in 3.01 s; a process that exited a second in ended
  its capture with an error a second in. (2026-12-02, `audioprobe --only mic-device,output-device,stall --tone`):
  `endpoints` listed Speakers and Headphones and the two Realtek microphones with the default of each; the
  non-default Microphone Array, held by id, peaked at -12 dBFS, and loopback of the non-default Headphones heard the tone
  played on them. The reader sleeping 500 ms lost 399 ms with the 100 ms buffer (flagged, overflow 399 ms; a timeline
  stamped as remoted's called it 386 ms) and nothing with two seconds (3,010 ms of sound in 3,007 ms, stamps in order);
  sleeping 2.6 s, the two-second buffer lost 600 ms (flagged 600, the timeline 585).

## Measured

**Desktop duplication of a real desktop, through intentic-remoted** (2026-11-20, rog: the 2560x1600 panel at its native
size, Quick Sync chosen by its self-test, 60 fps): `tests/screen_windows.rs measure` in remoted, a release remoted and a
fake sandbox's uplink on loopback, one viewer acking every frame on arrival, cast-win's `pattern` drawing in a
1280x800 window in the middle of the panel (the owner was using the computer), 10 s per scene; CPU is remoted's whole
process. Latency is from capture to the frame's arrival at the viewer.

| run | path | scene | fps | Mbit/s | capture to arrival p50 / p95 / p99 | CPU |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | remoted's own duplication | scroll | 59 | 0.3 | 14.6 / 25.4 / 32.7 ms | 0.10 cores |
| 1 | remoted's own duplication | video | 60 | 1.8 | 14.7 / 23.5 / 30.5 ms | 0.12 cores |
| 2 | the SYSTEM helper (service) | scroll | 59 | 0.5 | 15.0 / 30.3 / 36.5 ms | 0.08 cores |
| 2 | the SYSTEM helper (service) | video | 60 | 2.5 | 14.4 / 30.3 / 38.9 ms | 0.14 cores |
| 3 | remoted's own duplication | scroll | 59 | 0.9 | 28.5 / 34.2 / 39.7 ms | 0.18 cores |
| 3 | the helper run as the user | scroll | 58 | 1.0 | 28.5 / 36.7 / 39.6 ms | 0.14 cores |
| 3 | remoted's own duplication | video | 59 | 2.0 | 28.8 / 34.5 / 39.5 ms | 0.17 cores |
| 3 | the helper run as the user | video | 58 | 2.4 | 28.6 / 38.0 / 43.6 ms | 0.17 cores |

Run 3 was taken back to back on one path and then the other while rog was short of memory (0.8 GiB of 31 GiB free);
its 28 ms is the machine's state that half hour, not either path's. Through the helper a frame costs the same as on
remoted's own duplication: the mirror is shared across processes exactly as it is across devices. The first frame
arrived 0.6-1.3 s after the socket opened (the encoder's self-test running on first use).

**The pipeline, end to end on the computer itself, synthetic picture** (2026-11-20) on `rog` (RTX 5080 Laptop GPU, Intel Graphics driving the 2560x1600 240 Hz panel, Windows 11 26200) and
`omen` (RTX 3080 Laptop GPU driving an LG TV at 1920x1080, Intel UHD driving the 2560x1440 panel, Windows 11 26300), both
on mains power, release builds cross-compiled here with cargo-xwin. Every self-test passed where its hardware is: NVENC
on both RTX GPUs, Intel's Quick Sync MFT on both iGPUs, openh264 on both; all three monitors duplicated with GPU frames.

**The pipeline, end to end on the computer itself** (`examples/serve.rs --synthetic`, cast-core's `examples/viewer.rs`
over loopback TCP, 10 s after 2 s of warm-up, the server's whole process CPU). Neither laptop could be duplicated with
moving content while measured (omen sat at its sign-in screen, which duplication captures but no window draws over; rog
refused duplication with `E_ACCESSDENIED` for every process from about 16:00 on while its input desktop was still the
person's own, and by 16:30 GDI read it black, its display most likely asleep), so the picture is drawn on the encoder's GPU and copied into the pipeline's frame on the GPU, as the
duplicated desktop is; what is left out is duplication's own wait for the next composed frame. Scroll: a text page
moving 8 px a frame; video: a smooth picture panning.

| computer | size | encoder | scene | fps | Mbit/s | capture to arrival p50 / p90 / p99 | CPU |
| --- | --- | --- | --- | --- | --- | --- | --- |
| rog | 1920x1080 | NVENC | scroll | 60 | 11.8 | 2.9 / 6.5 / 12.4 ms | 0.05 cores |
| rog | 1920x1080 | NVENC | video | 60 | 3.4 | 10.7 / 11.6 / 15.8 ms | 0.07 cores |
| rog | 1920x1080 | Quick Sync (MF) | scroll | 60 | 20.0 | 7.8 / 8.6 / 17.8 ms | 0.14 cores |
| rog | 1920x1080 | Quick Sync (MF) | video | 60 | 13.1 | 7.7 / 8.3 / 13.7 ms | 0.06 cores |
| rog | 1920x1080 | openh264 | scroll | 58 | 6.5 | 15.0 / 29.7 / 42.4 ms | 0.92 cores |
| rog | 1920x1080 | openh264 | video | 60 | 9.1 | 13.2 / 15.3 / 19.9 ms | 0.91 cores |
| omen | 1920x1080 | NVENC | scroll | 60 | 12.1 | 11.3 / 12.1 / 13.0 ms | 0.05 cores |
| omen | 1920x1080 | NVENC | video | 60 | 3.3 | 11.2 / 12.1 / 12.6 ms | 0.02 cores |
| omen | 1920x1080 | Quick Sync (MF) | scroll | 60 | 33.2 | 7.3 / 9.9 / 25.8 ms | 0.10 cores |
| omen | 1920x1080 | Quick Sync (MF) | video | 60 | 16.1 | 7.1 / 8.1 / 9.4 ms | 0.07 cores |
| omen | 1920x1080 | openh264 | scroll | 59 | 6.5 | 20.9 / 34.2 / 50.2 ms | 1.09 cores |
| omen | 1920x1080 | openh264 | video | 60 | 9.0 | 19.0 / 27.1 / 39.9 ms | 1.19 cores |
| rog | 2560x1600 | NVENC | scroll | 60 | 21.2 | 5.1 / 12.0 / 17.2 ms | 0.04 cores |
| rog | 2560x1600 | NVENC | video | 60 | 5.8 | 12.1 / 24.4 / 49.6 ms | 0.03 cores |
| rog | 2560x1600 | Quick Sync (MF) | scroll | 60 | 34.6 | 13.0 / 19.7 / 33.7 ms | 0.07 cores |
| rog | 2560x1600 | Quick Sync (MF) | video | 60 | 24.2 | 12.6 / 13.2 / 13.9 ms | 0.09 cores |
| rog | 2560x1600 | openh264 | scroll | 46 | 6.7 | 49.2 / 77.4 / 99.7 ms | 1.31 cores |
| rog | 2560x1600 | openh264 | video | 57 | 16.2 | 33.4 / 48.2 / 64.2 ms | 1.37 cores |
| omen | 2560x1440 | NVENC | scroll | 60 | 18.9 | 16.4 / 18.0 / 20.0 ms | 0.06 cores |
| omen | 2560x1440 | NVENC | video | 60 | 5.0 | 16.6 / 17.7 / 21.9 ms | 0.02 cores |
| omen | 2560x1440 | Quick Sync (MF) | scroll | 60 | 52.8 | 10.4 / 18.3 / 44.4 ms | 0.15 cores |
| omen | 2560x1440 | Quick Sync (MF) | video | 60 | 25.5 | 10.6 / 14.2 / 16.3 ms | 0.14 cores |
| omen | 2560x1440 | openh264 | scroll | 41 | 6.5 | 54.1 / 93.2 / 113.8 ms | 1.52 cores |
| omen | 2560x1440 | openh264 | video | 40 | 10.7 | 57.8 / 78.6 / 94.6 ms | 1.69 cores |

**The encoders alone** (`examples/encbench.rs`, frames paced at 60 fps, a picture copied into the frame on the GPU before
each; wall time from the frame handed over to its access unit back, CPU of that call; `move` is what the path spends
moving the picture through memory per frame):

| computer | size | encoder | scroll: wall p50, CPU | video: wall p50, CPU | move |
| --- | --- | --- | --- | --- | --- |
| rog | 1920x1080 | NVENC | 2.0 ms, 0.14 ms | 9.7 ms, 0.34 ms | none |
| rog | 1920x1080 | NVENC through memory | 2.0 ms, 0.41 ms | 11.2 ms, 0.48 ms | 1.3 ms |
| rog | 1920x1080 | Quick Sync (MF) | 7.1 ms, 0.82 ms | 6.9 ms, 0.61 ms | none |
| rog | 1920x1080 | openh264 | 9.2 ms, 5.4 ms | 5.1 ms, 1.0 ms | 1.7 ms |
| rog | 2560x1600 | NVENC | 10.6 ms, 0.07 ms | 10.9 ms, 0.41 ms | none |
| rog | 2560x1600 | NVENC through memory | 26.1 ms, 0.68 ms | 26.7 ms, 0.14 ms | 3.5-4.7 ms |
| rog | 2560x1600 | Quick Sync (MF) | 12.0 ms, 0.61 ms | 11.9 ms, 0.75 ms | none |
| rog | 2560x1600 | openh264 | 19.5 ms, 13.9 ms | 10.0 ms, 2.1 ms | 3.3-3.5 ms |
| omen | 1920x1080 | NVENC | 6.6 ms, 0.48 ms | 10.1 ms, 0.0 ms | none |
| omen | 1920x1080 | Quick Sync (MF) | 5.9 ms, 0.61 ms | 6.1 ms, 0.88 ms | none |
| omen | 2560x1440 | NVENC | 16.0 ms, 0.2 ms | 15.5 ms, 0.54 ms | none |
| omen | 2560x1440 | NVENC through memory | 24.6 ms, 0.48 ms | 19.3 ms, 0.34 ms | 1.4-2.0 ms |
| omen | 2560x1440 | Quick Sync (MF) | 8.3 ms, 0.54 ms | 8.5 ms, 0.41 ms | none |
| omen | 2560x1440 | openh264 | 17.9 ms, 11.4 ms | 15.3 ms, 1.5 ms | 3.4-4.0 ms |

What the numbers say:

- **NVENC's latency follows the laptop GPU's clock.** The same 1600p encode took 3.5-4.3 ms for the first seconds of a
  run and 10-11 ms once the GPU had settled at the light load a 60 fps stream is (unpaced it stays at 1.4 ms at 1080p).
  Its CPU is negligible either way (0.02-0.07 cores for the whole process at 1080p60). Holding the clock up is a driver
  setting (NVIDIA's "prefer maximum performance" for the process), which cast-win does not change: it is the person's
  computer, and it costs power and heat for as long as a screen is watched. It is the largest delay left on these GPUs
  (2026-12-22): 10.5 ms a picture at 1080p and 17.2 at 1600p, against 1.4 and about 4 at full clock.
- **NVENC does not say that it reorders nothing**, and a decoder then holds pictures back (`encbench`'s
  `reorderDeclared` is null for it). cast-core adds it ([its README](../cast-core/README.md), "Nothing is reordered, and
  the stream says so"). `encbench --dump DIR` writes each stream as the encoder made it and as it is sent.
- **Quick Sync is the steadier path on these laptops**: 6-12 ms whatever the clock, under 0.15 cores, and on an
  Optimus panel it is the only zero-copy one, so selection takes it before NVENC through memory.
- **NVENC through memory** costs 1.3-4.7 ms of CPU per full-screen frame (0.1-0.3 cores at 60 fps of full motion) and adds
  9-16 ms of latency at 1440p/1600p: correct, and the last hardware choice.
- **openh264** holds 60 fps at 1080p on one core; at 1440p and up it falls behind on full-screen motion (40-57 fps). In
  screen-content mode it turns scene-change detection on whatever it is told, and with no long-term references a scene
  change is an IDR it was not asked for: the synthetic video's jump back to its first picture every 30 frames came out
  as 2 keyframes a second. A real desktop's equivalent is a window switch.
- Quick Sync spends its peak bitrate even on unchanged pictures (6-10 Mbit/s on a still scene when fed one every frame);
  the pipeline sends no frame for a still screen, so this costs only during paint-over.

Not measured yet: across a network (the Windows firewall asks the person at the screen before a program listens on the
LAN, so every run here was on the computer's own loopback), NVENC and openh264 on a real desktop (rog's panel picks
Quick Sync), and a desktop moving over its whole area.

### rog's refusal (2026-11-20)

From about 16:00 UTC duplication answered `E_ACCESSDENIED` for every process on rog while the input desktop was still
`Default`, and from about 16:30 GDI read it black. Its event log: the owner's last input was about 15:59 (a firewall
prompt dismissed through the agent); `Kernel-Power` 506 "entering Modern Standby" and a `MonitorSettingChange` to off
at 16:29:03, exactly the 30 minutes rog's plan turns the display off after on mains power. So the black from 16:30 was
the display off (Modern Standby begins at display-off on this laptop, and Windows composes nothing then). Nothing in
the logs a user may read marks 16:00; the readable signal then was idle time. Locking alone is not it: on omen,
locked with the lock screen's curtain up, the input desktop is `Default` and duplication works and shows the curtain;
only the credential screen behind it (after a key) is the secure `Winlogon` desktop, which a user process may not
open. What changed is that cast-win no longer guesses: the refusal is explained from the session's lock state, the
input desktop, whether the session is the one on screen and the display's power ([session.rs](src/session.rs)), said
in the placeholder, `/info` (`screen.session`) and `/stats` (`screens[].capture`), and recovered from by itself when
the cause goes. A refusal none of those explains is logged with the whole state and falls back to GDI, which hands
back within 5 s of duplication working again. `examples/dupwatch.rs` logs the same state with what duplication and GDI
answer, every few seconds, for catching the next one.

## Testing

```sh
cargo xwin check -p cast-win --target x86_64-pc-windows-msvc --tests --examples
cargo xwin test -p cast-win --target x86_64-pc-windows-msvc --release --no-run   # then run the test .exe on Windows
cargo xwin build -p cast-win --target x86_64-pc-windows-msvc --release --examples
```

The unit tests (cursor shapes, scancodes, the clipboard's HTML and DIB round trips, GDI's tiles, NVENC's struct layouts,
monitor ids, the helper's wire messages and Ctrl+Alt+Del, a refusal's cause) run on a Windows PC. The examples run on
one too: `probe` (adapters, monitors, a capture and screenshot of each, every encoder's self-test), `dupcheck` (what
duplication answers per output), `dupwatch` (that, the session's state and whether GDI reads black, over time),
`encbench`, `serve` (a monitor, or `--synthetic`, served over loopback TCP with cast-core's router) with cast-core's
`viewer` example, and `pattern` (scroll, video or noise in a window of its own that never takes focus, `--size` for a
window smaller than the monitor), and `audioprobe` (the default devices' names, every output and microphone, the
programs with sound, and a few seconds of each kind of source with its peak level; `--tone` plays a quiet tone from the
probe and measures it in each, `mic-device` and `output-device` capture a device that is not the default by its id,
`stall` sleeps the reader and says what each buffer size lost).

## Credits

The input's handling of characters and layouts, the loopback loop and the clipboard's DIB conversions follow voxl's
Windows backend ([voxl](https://github.com/tembo/voxl), Tembo, MIT; castd's [LICENSE](../../LICENSE)). The NVENC bindings
are generated from NVIDIA's nvEncodeAPI.h as ffnvcodec ships it (MIT). openh264 is Cisco's (BSD-2-Clause), opus1 is
libopus ported to Rust (BSD-3-Clause).
