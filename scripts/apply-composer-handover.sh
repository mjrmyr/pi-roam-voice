#!/bin/sh
set -eu
package=${1:-node_modules/@earendil-works/pi-roam}
patch_file=$(dirname "$0")/../patches/pi-roam-1.10-composer-handover.patch
if patch -R --dry-run -f -s -d "$package" -p1 < "$patch_file" >/dev/null 2>&1; then
	exit 0
fi
patch -f -d "$package" -p1 < "$patch_file"
