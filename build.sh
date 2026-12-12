#!/bin/sh
# Rebuilds CropAndLock-x86_64.AppImage from crop-lock@local/ + AppDir/.
# build/runtime-x86_64 is the AppImage type-2 runtime (xz squashfs, needs libfuse2).
set -e
cd "$(dirname "$0")"
glib-compile-schemas crop-lock@local/schemas
rm -rf AppDir/crop-lock@local && cp -r crop-lock@local AppDir/
mksquashfs AppDir build/app.sqfs -root-owned -noappend -comp xz -quiet >/dev/null
cat build/runtime-x86_64 build/app.sqfs > CropAndLock-x86_64.AppImage
chmod +x CropAndLock-x86_64.AppImage
rm build/app.sqfs
echo "built CropAndLock-x86_64.AppImage"
