# cast-core

castd's streaming engine without a platform, a socket or an encoder library: what is encoded for whom, at which rate, and what each viewer is sent.

A platform brings a screen source, a capture, an input sink and optionally sound. [cast-x11](../cast-x11) is the Linux one and [cast-win](../cast-win) the Windows one. An encoder is a layer from its own package: [cast-aom](../cast-aom) for AV1, and for H.264 [cast-x264](../cast-x264), [cast-openh264](../cast-openh264), [cast-nvenc](../cast-nvenc) or [cast-vaapi](../cast-vaapi).

## Rules

- A capture that fails for good ends the pipeline with a reason. A program with one screen exits on that; one with more must start it again.
- Nothing here links a library or opens a socket, so its tests run anywhere, on a clock of their own.
- One encoder serves every viewer of a window, so one that takes only H.264, or only AV1, decides for all of them; of two that cannot agree, the first. A recording keeps the codec it began in.
- A change of codec restarts the stream like a resize: every viewer gets a new `hello`, then a keyframe. Frame numbers run on, so a late ack never counts for a new frame.
- Test NVIDIA, VA-API and Windows paths on real hardware. Some drivers crash or return empty pictures, so a long-lived daemon tries an encoder in a child process first.

## Key files

- [src/capture.blood](src/capture.blood): what a platform implements for the picture.
- [src/encoder.blood](src/encoder.blood): encoder kinds, fallback and self-test.
- [src/video.blood](src/video.blood): damage, sharpening, and what each viewer is sent or skips.
- [src/choice.blood](src/choice.blood): when a picture goes out in AV1, and when in H.264.
- [src/hub.blood](src/hub.blood): one window's viewers and what they share.
- [src/rate.blood](src/rate.blood): which viewer sets the bitrate.
- [src/packed.blood](src/packed.blood): exact pixels for a still screen across a network.
- [src/token.blood](src/token.blood): the media socket's token.

## Commands

```sh
blood test _sandbox/castd/crates/cast-core
```

[browser-bench](../browser-bench) measures what a viewer sees over a slow, lossy link.
