#!/bin/sh
# Build .ipk files without a full OpenWrt buildroot.
# Usage:
#     scripts/build-ipk.sh [outdir]
# Core binaries are the official upstream release binaries
set -eu
cd "$(dirname "$0")/.."
OUT="${1:-dist}"
VERSION="314.75"
PKGREL="39"
mkdir -p "$OUT"

# Force package permissions regardless of build-host umask / source modes:
# dirs 755, files 644 (htdocs must be world-readable for uhttpd),
# executables 755, UCI config (holds passwords) 600.
normalize_perms() {
	data="$1"
	# numeric chmod alone does not clear setgid on dirs; strip it too
	find "$data" -type d -exec chmod 755 {} + -exec chmod g-s {} +
	find "$data" -type f -exec chmod 644 {} + -exec chmod a-s {} +
	for f in etc/init.d/yamabiko \
		etc/uci-defaults/99_luci-app-yamabiko \
		usr/bin/yamabiko \
		usr/libexec/yamabiko-ctl \
		usr/libexec/yamabiko-lib \
		usr/libexec/yamabiko-migrate \
		usr/libexec/yamabiko-monitor; do
		if [ -f "$data/$f" ]; then chmod 755 "$data/$f"; fi
	done
	if [ -f "$data/etc/config/yamabiko" ]; then
		chmod 600 "$data/etc/config/yamabiko"
	fi
}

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
	normalize_perms "$data"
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
cp luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js \
   "$stage/data/www/luci-static/resources/view/"
echo "/etc/config/yamabiko" > "$stage/conffiles"
cat > "$stage/postinst" <<'EOF'
#!/bin/sh
# opkg runs postinst on install and upgrade. IPKG_INSTROOT is
# empty on a live root and "/" in some installers; both are live.
if [ -z "$IPKG_INSTROOT" ] || [ "$IPKG_INSTROOT" = "/" ]; then
	chmod 600 /etc/config/yamabiko 2>/dev/null
	# repair modes from older broken packages (uhttpd 403 on the view)
	chmod 755 /www/luci-static/resources/view 2>/dev/null
	chmod 644 /www/luci-static/resources/view/yamabiko-r39.js \
		/usr/share/luci/menu.d/luci-app-yamabiko.json \
		/usr/share/rpcd/acl.d/luci-app-yamabiko.json 2>/dev/null
	chmod 755 /usr/libexec/yamabiko-ctl /usr/libexec/yamabiko-lib 2>/dev/null
	/usr/libexec/yamabiko-migrate 2>/dev/null
	# Respect the UCI enabled switch: enabled=1 -> enable +
	# restart. A fresh install ships enabled=0 with no servers
	# yet; give it the boot link only, so flipping 启用 in LuCI
	# survives reboot (init won't run the core while enabled=0).
	# An existing config with enabled=0 is a deliberate disable:
	# don't re-enable or start it on upgrade.
	if [ "$(uci -q get yamabiko.main.enabled)" = "1" ]; then
		/etc/init.d/yamabiko enable 2>/dev/null
		logger -t yamabiko "package installed/upgraded; restarting service"
		/etc/init.d/yamabiko restart 2>/dev/null
	elif [ -z "$(uci -q get yamabiko.main.current)" ] && \
	     ! uci -q show yamabiko 2>/dev/null | grep -q '=server$'; then
		/etc/init.d/yamabiko enable 2>/dev/null
	fi
	rm -f /tmp/luci-indexcache
	rm -rf /tmp/luci-modulecache/*
	/etc/init.d/rpcd reload 2>/dev/null
fi
exit 0
EOF
cat > "$stage/prerm" <<'EOF'
#!/bin/sh
# opkg runs prerm on upgrade too ("upgrade" arg): only stop and
# disable on real removal. On upgrade the old core keeps running
# until postinst restarts it onto the new files.
if [ -z "$IPKG_INSTROOT" ] || [ "$IPKG_INSTROOT" = "/" ]; then
	case "$1" in
		remove)
			/etc/init.d/yamabiko stop 2>/dev/null
			/etc/init.d/yamabiko disable 2>/dev/null
			;;
	esac
fi
exit 0
EOF
make_ipk luci-app-yamabiko all "$stage/data" \
	"libc, luci-base, yamabiko, kmod-tun, ip-full, iptables-nft, curl, ca-bundle" \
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
	# Core installed/upgraded on its own must start the service
	# too; no-op without the LuCI init script.
	cat > "$stage/postinst" <<'EOF'
#!/bin/sh
if [ -z "$IPKG_INSTROOT" ] || [ "$IPKG_INSTROOT" = "/" ]; then
	if [ -x /etc/init.d/yamabiko ] && [ "$(uci -q get yamabiko.main.enabled)" = "1" ]; then
		logger -t yamabiko "core package installed/upgraded; restarting service"
		/etc/init.d/yamabiko restart 2>/dev/null
	fi
fi
exit 0
EOF
	make_ipk yamabiko "$arch" "$stage/data" \
		"libc, kmod-tun, ip-full, iptables-nft, curl, ca-bundle" \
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
