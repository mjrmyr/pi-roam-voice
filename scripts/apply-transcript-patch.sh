#!/bin/sh
set -eu
package=${1:-node_modules/@earendil-works/pi-roam}
for patch_file in "$(dirname "$0")"/../patches/pi-roam-1.10-*.patch; do
	if ! patch -R --dry-run -f -s -d "$package" -p1 < "$patch_file" >/dev/null 2>&1; then
		patch -f -d "$package" -p1 < "$patch_file"
	fi
done
