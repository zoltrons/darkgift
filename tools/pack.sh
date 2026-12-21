#!/bin/sh
# Assembles a clean dist/ folder for loading unpacked or zipping for store upload. Run: sh tools/pack.sh
set -e
cd "$(dirname "$0")/.."
rm -rf dist
mkdir -p dist/src dist/assets
cp manifest.json dist/
cp src/*.js src/*.html src/*.css dist/src/
cp assets/icon-*.png dist/assets/
