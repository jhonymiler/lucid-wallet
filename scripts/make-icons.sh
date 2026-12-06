#!/bin/sh
# Toolbar/store icons: the Lucid mark (open frame with an outgoing arrow) in dark on the accent color,
# drawn at 512 px and downscaled. Same geometry as ICONS.logo in extension/ui.js (stroke 9 at 5x scale);
# the frame is filled shapes because ImageMagick's SVG renderer drops strokes.
set -e
cd "$(dirname "$0")/../extension"
big=$(mktemp --suffix=.png)
magick -size 512x512 xc:none -fill '#ff793d' -draw 'roundrectangle 0,0 511,511 120,120' -fill '#251006' \
  -draw 'rectangle 88,98 134,414' -draw 'rectangle 111,391 411,437' -draw 'circle 111,414 134,414' \
  -draw 'rectangle 196,75 411,121' -draw 'rectangle 388,98 434,324' -draw 'circle 411,98 434,98' \
  -fill none -stroke '#251006' -strokewidth 36 -draw 'stroke-linecap round line 211,309 331,189' "$big"
for s in 16 32 48 128; do magick "$big" -filter Lanczos -resize ${s}x${s} icon-$s.png; done
rm "$big"
