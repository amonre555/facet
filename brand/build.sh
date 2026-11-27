#!/bin/sh
# Regénère les images à partir des SVG (nécessite rsvg-convert : brew install librsvg)
set -e
cd "$(dirname "$0")/.."
rsvg-convert -w 1024 -h 1024 brand/icon.svg -o app/src-tauri/icons/icon.png
rsvg-convert -w 900 brand/logo.svg -o docs/logo.png
cp brand/mark.svg app/ui/assets/mark.svg
echo "ok"
