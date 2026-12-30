#!/bin/sh
# Update every version pin to a new upstream yamabiko release.
# Usage: scripts/update-version.sh 313.43
set -eu
version="${1:?usage: update-version.sh VERSION}"
cd "$(dirname "$0")/.."

sums="$(mktemp)"
trap 'rm -f "$sums"' EXIT
curl -L --fail -o "$sums" \
  "https://github.com/AFK-in-RL/yamabiko/releases/download/v${version}/SHA256SUMS-${version}"
amd64_hash="$(awk -v n="yamabiko-${version}-linux-amd64.tar.gz" '$2 == n || $2 == "*"n {print $1}' "$sums")"
arm64_hash="$(awk -v n="yamabiko-${version}-linux-arm64.tar.gz" '$2 == n || $2 == "*"n {print $1}' "$sums")"
[ -n "$amd64_hash" ] && [ -n "$arm64_hash" ] || { echo "hashes not found" >&2; exit 1; }

old="$(sed -n 's/^VERSION="\(.*\)"/\1/p' scripts/build-ipk.sh)"
for f in scripts/build-ipk.sh scripts/build-apk.sh yamabiko/Makefile \
         luci-app-yamabiko/root/usr/libexec/yamabiko-ctl README.md; do
  sed -i "s/${old}/${version}/g" "$f"
done
python3 - "$amd64_hash" "$arm64_hash" <<'PYEOF'
import re, sys, pathlib
p = pathlib.Path("yamabiko/Makefile")
s = p.read_text()
hashes = iter(sys.argv[1:3])
s = re.sub(r"PKG_HASH:=[0-9a-f]{64}",
           lambda m: "PKG_HASH:=" + next(hashes), s)
p.write_text(s)
PYEOF
echo "updated $old -> $version"
