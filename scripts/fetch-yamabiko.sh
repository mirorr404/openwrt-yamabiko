#!/bin/sh
# Download official yamabiko release binaries (linux amd64/arm64),
# verify them against the upstream SHA256SUMS, and print the two
# binary paths (amd64 first, arm64 second), one per line.
# Usage: scripts/fetch-yamabiko.sh VERSION DESTDIR
set -eu
version="${1:?usage: fetch-yamabiko.sh VERSION DESTDIR}"
dest="${2:?usage: fetch-yamabiko.sh VERSION DESTDIR}"
mkdir -p "$dest"
base="https://github.com/AFK-in-RL/yamabiko/releases/download/v${version}"

if [ ! -f "$dest/yamabiko-amd64" ] || [ ! -f "$dest/yamabiko-arm64" ]; then
	curl -L --fail -o "$dest/SHA256SUMS" "$base/SHA256SUMS-${version}" >&2
	for arch in amd64 arm64; do
		name="yamabiko-${version}-linux-${arch}"
		curl -L --fail -o "$dest/$name.tar.gz" "$base/$name.tar.gz" >&2
		expected="$(awk -v n="$name.tar.gz" '$2 == n || $2 == "*"n {print $1}' "$dest/SHA256SUMS")"
		actual="$(sha256sum "$dest/$name.tar.gz" | awk '{print $1}')"
		if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
			echo "yamabiko $arch SHA256 mismatch: expected=$expected actual=$actual" >&2
			exit 1
		fi
		mkdir -p "$dest/$name"
		tar -xzf "$dest/$name.tar.gz" -C "$dest/$name" --strip-components=1
		cp "$dest/$name/yamabiko" "$dest/yamabiko-$arch"
		for f in LICENSE NOTICE THIRD-PARTY-LICENSES.txt; do
			[ -f "$dest/$name/$f" ] && cp "$dest/$name/$f" "$dest/yamabiko-$arch.$f"
		done
	done
fi
echo "$dest/yamabiko-amd64"
echo "$dest/yamabiko-arm64"
