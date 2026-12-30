#!/bin/sh
# Build .ipk files without a full OpenWrt buildroot.
# Usage:
#     scripts/build-ipk.sh [outdir]
# Core binaries are the official upstream release binaries
set -eu
cd "$(dirname "$0")/.."
OUT="${1:-dist}"
VERSION="313.91"
PKGREL="8"
mkdir -p "$OUT"

make_ipk() {
	# $1 package  $2 architecture  $3 data-dir  $4 depends  $5 description
	pkg="$1"; arch="$2"; data="$3"; depends="$4"; desc="$5"
	work="$(mktemp -d)"
	mkdir -p "$work/control"
	cat > "$work/control/control" <<EOF
Package: $pkg
Version: $VERSION-$PKGREL
Architecture: $arch
Maintainer: Chow's Muse
Section: net
Priority: optional
Depends: $depends
License: PolyForm-Noncommercial-1.0.0
Description: $desc
EOF
	if [ -f "$data/../conffiles" ]; then
		cp "$data/../conffiles" "$work/control/conffiles"
	fi
	for s in postinst prerm postrm; do
		if [ -f "$data/../$s" ]; then
			cp "$data/../$s" "$work/control/$s"
			chmod 755 "$work/control/$s"
		fi
	done
	echo "2.0" > "$work/debian-binary"
	# Normalize permissions (build host umask must not leak into the ipk);
	# the UCI config holds a password and stays 600.
	find "$data" -type d -exec chmod 755 {} +
	find "$data" -type f -exec chmod a+r {} +
	[ -f "$data/etc/config/yamabiko" ] && chmod 600 "$data/etc/config/yamabiko"
	(cd "$data" && tar --owner=0 --group=0 --numeric-owner -czf "$work/data.tar.gz" .)
	(cd "$work/control" && tar -czf "$work/control.tar.gz" .)
	(cd "$work" && tar -czf "$OLDPWD/$OUT/${pkg}_${VERSION}-${PKGREL}_${arch}.ipk" ./debian-binary ./data.tar.gz ./control.tar.gz 2>/dev/null || \
	 tar -czf "$OUT/${pkg}_${VERSION}-${PKGREL}_${arch}.ipk" ./debian-binary ./data.tar.gz ./control.tar.gz)
	rm -rf "$work"
	echo "built $OUT/${pkg}_${VERSION}-${PKGREL}_${arch}.ipk"
}

# --- luci-app-yamabiko (all) ---
stage="$(mktemp -d)"
mkdir -p "$stage/data"
cp -r luci-app-yamabiko/root/. "$stage/data/"
mkdir -p "$stage/data/www/luci-static/resources/view"
cp luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko.js \
   "$stage/data/www/luci-static/resources/view/"
chmod 755 "$stage/data/etc/init.d/yamabiko" \
                    "$stage/data/usr/libexec/yamabiko-ctl" \
                    "$stage/data/usr/libexec/yamabiko-migrate" \
          "$stage/data/etc/uci-defaults/99_luci-app-yamabiko"
chmod 600 "$stage/data/etc/config/yamabiko"
echo "/etc/config/yamabiko" > "$stage/conffiles"
cat > "$stage/postinst" <<'EOF'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] || {
	chmod 600 /etc/config/yamabiko 2>/dev/null
	/usr/libexec/yamabiko-migrate 2>/dev/null
	/etc/init.d/yamabiko enable 2>/dev/null
	[ "$(uci -q get yamabiko.main.enabled)" = "1" ] && /etc/init.d/yamabiko restart 2>/dev/null
	rm -f /tmp/luci-indexcache
	rm -rf /tmp/luci-modulecache/*
	/etc/init.d/rpcd reload 2>/dev/null
}
exit 0
EOF
cat > "$stage/prerm" <<'EOF'
#!/bin/sh
[ -n "$IPKG_INSTROOT" ] || {
	/etc/init.d/yamabiko stop 2>/dev/null
	/etc/init.d/yamabiko disable 2>/dev/null
}
exit 0
EOF
make_ipk luci-app-yamabiko all "$stage/data" \
	"libc, luci-base, kmod-tun, ip-full, iptables-nft, iptables-mod-conntrack-extra, curl, ca-bundle" \
	"LuCI support for Yamabiko, the tsubasa VPN client"
rm -rf "$stage"

# --- yamabiko client (per arch): TCP stream mode + LAN gateway ---
# Binaries come from YAMABIKO_X64/YAMABIKO_ARM64, or are downloaded
# from the official yamabiko release of the same version.
build_yamabiko() {
	arch="$1"; bin="$2"
	[ -n "$bin" ] && [ -f "$bin" ] || { echo "skip yamabiko $arch: no binary"; return 0; }
	stage="$(mktemp -d)"
	mkdir -p "$stage/data/usr/bin" "$stage/data/usr/share/doc/yamabiko"
	install -m 0755 "$bin" "$stage/data/usr/bin/yamabiko"
	for f in LICENSE NOTICE THIRD-PARTY-LICENSES.txt; do
		if [ -f "$(dirname "$bin")/$f" ]; then
			cp "$(dirname "$bin")/$f" "$stage/data/usr/share/doc/yamabiko/"
		elif [ -f "$bin.$f" ]; then
			cp "$bin.$f" "$stage/data/usr/share/doc/yamabiko/$f"
		fi
	done
	make_ipk yamabiko "$arch" "$stage/data" \
		"libc, kmod-tun, ip-full, iptables-nft, iptables-mod-conntrack-extra, curl, ca-bundle" \
		"Yamabiko VPN client for tsubasa: TCP stream mode, split routing, LAN gateway"
	rm -rf "$stage"
}
if [ -z "${YAMABIKO_X64:-}" ] || [ -z "${YAMABIKO_ARM64:-}" ]; then
	yamabiko_bins="$(sh scripts/fetch-yamabiko.sh "$VERSION" "$(mktemp -d)/yamabiko")"
	YAMABIKO_X64="$(echo "$yamabiko_bins" | sed -n 1p)"
	YAMABIKO_ARM64="$(echo "$yamabiko_bins" | sed -n 2p)"
fi
build_yamabiko x86_64 "$YAMABIKO_X64"
build_yamabiko aarch64_generic "$YAMABIKO_ARM64"
ls -lh "$OUT"
