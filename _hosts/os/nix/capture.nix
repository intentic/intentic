# What a sandbox hears and sees of the PC it runs on goes through this program of ours (../capture/capture.c): PipeWire on the
# one side, and on the other a pipe and a device of the sandbox's own. libyuv turns whatever a camera gives into the one format
# every program reads; most cameras give JPEG.
{ pkgs, pipewire }:
pkgs.runCommandCC "intentic-capture" { nativeBuildInputs = [ pkgs.pkg-config ]; buildInputs = [ pipewire pkgs.libyuv ]; } ''
  mkdir -p $out/bin
  $CC -std=gnu17 -D_GNU_SOURCE -O2 -Wall -Wextra -Werror -o $out/bin/intentic-capture ${../capture/capture.c} \
    $(pkg-config --cflags libpipewire-0.3 | sed 's/-I/-isystem /g') $(pkg-config --libs libpipewire-0.3) -lyuv
''
