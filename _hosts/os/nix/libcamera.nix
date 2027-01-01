# What makes a picture out of a laptop's camera that is not on USB (../README.md, "A laptop's own camera"): the kernel gives
# only what the sensor has, raw. libcamera knows the sensors, lights the picture and colours it, on the graphics chip where
# there is one that can. PipeWire's plugin for it shows the camera to the session's programs.
#
# Nixpkgs' has every camera there is and the programs to try them with, and brings GStreamer, Python and tracing along. Ours
# has the two kinds of camera a PC has beside USB, which stays with the kernel's own driver. All of it has its source: Intel's
# image processing (`ipu6-camera-bins`, `ipu7-camera-bins`), which also knows each sensor's colours, is a closed binary.
{ pkgs }:
let inherit (pkgs) lib; in
(pkgs.libcamera.override { withTracing = false; }).overrideAttrs (was: {
  patches = (was.patches or [ ]) ++ [ ./libcamera-whole.patch ];
  buildInputs = lib.filter (p: !lib.elem (lib.getName p) [ "gstreamer" "gst-plugins-base" "libevent" "pybind11" "gtest" "libdrm" ]) was.buildInputs;
  # The last word on an option counts.
  mesonFlags = was.mesonFlags ++ [
    "-Dpipelines=simple,ipu3" "-Dipas=softisp,ipu3"
  ] ++ map (o: lib.mesonEnable o false) [ "cam" "gstreamer" "lc-compliance" "pycamera" "qcam" "tracing" "v4l2" ];
})
