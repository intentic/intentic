# What the sound of the desktop edition can be improved with: the filter an output ends in, and the room headphones play in
# (../README.md, "Sound"). Both are ours. The ears the room is heard with are the University of York's (../sound/room.py),
# under the Apache License 2.0, which goes along with them.
{ pkgs }:
let
  ears = pkgs.fetchurl {
    url = "https://sofacoustics.org/data/database/sadie/D1_48K_24bit_256tap_FIR_SOFA.sofa";
    sha256 = "e6c72a84dd947b5ef75438ab96a9c2a32ed10f033472b9c4c11a49aff00a8a31";
  };
  python = pkgs.python3.withPackages (p: [ p.numpy p.h5py ]);
in
pkgs.runCommandCC "intentic-sound" { buildInputs = [ pkgs.ladspa-header ]; disallowedReferences = [ python ears ]; } ''
  mkdir -p $out/lib/ladspa $out/sound
  $CC -std=c11 -D_GNU_SOURCE -O2 -Wall -Wextra -Werror -fPIC -shared -o $out/lib/ladspa/finish.so ${../sound/finish.c} -lm
  ${python}/bin/python3 ${../sound/room.py} ${ears} $out/sound/room.wav
  cp ${pkgs.fetchurl {
    url = "https://www.apache.org/licenses/LICENSE-2.0.txt";
    sha256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30";
  }} $out/sound/LICENSE-ears
''
