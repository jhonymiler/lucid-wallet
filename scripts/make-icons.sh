#!/bin/sh
# Toolbar/store icons: the Lucid mark (a hexagon outline with a check) in dark on the accent color, drawn at 512 px
# and downscaled. Same geometry as ICONS.logo in extension/ui.js: the 24-unit glyph fills 22 of the mark's 30 px,
# so 1 unit = 15.64 px from an offset of 68 px; stroke 2 units.
set -e
cd "$(dirname "$0")/../extension"
big=$(mktemp --suffix=.png)
magick -size 512x512 xc:none -fill '#ff793d' -draw 'roundrectangle 0,0 511,511 120,120' \
  -fill none -stroke '#251006' -strokewidth 32 \
  -draw 'stroke-linejoin round polygon 256,99 396,177 396,334 256,412 115,334 115,177' \
  -draw 'stroke-linejoin round stroke-linecap round polyline 177,271 225,318 334,193' "$big"
for s in 16 32 48 128; do magick "$big" -filter Lanczos -resize ${s}x${s} icon-$s.png; done
rm "$big"
