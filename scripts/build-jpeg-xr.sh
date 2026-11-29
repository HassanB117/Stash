#!/bin/sh
set -eu

# mircomir/jxrlib 1.4.7. Keep the reviewed revision and checksum in sync.
revision=0e9a58411bc876a2737963c54748cfc40744a326
checksum=0dc2003c3fb4705fe910c6276a3125a1bc48e72c61a327c2d30adfeab559dcca
prefix=${1:?Usage: sh scripts/build-jpeg-xr.sh /absolute/install/prefix}
case "$prefix" in
  /*) ;;
  *) echo 'Installation prefix must be absolute' >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
archive=$work/jxrlib.tar.gz
curl --fail --silent --show-error --location "https://codeload.github.com/mircomir/jxrlib/tar.gz/$revision" --output "$archive"
printf '%s  %s\n' "$checksum" "$archive" | sha256sum -c -
mkdir "$work/source"
tar -xzf "$archive" -C "$work/source" --strip-components=1
make -C "$work/source" -j2 "$work/source/build/JxrDecApp"
install -Dm755 "$work/source/build/JxrDecApp" "$prefix/bin/JxrDecApp"
install -Dm644 "$work/source/LICENSE" "$prefix/share/licenses/jxrlib/LICENSE"
