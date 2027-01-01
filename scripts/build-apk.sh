#!/bin/sh
# Build .apk packages for OpenWrt 25.12+ (apk package manager).
# OpenWrt 24.10 and older use .ipk instead; see scripts/build-ipk.sh.
# Usage:
# APK_BIN must be apk-tools 3.x (apk mkpkg, ADB format), e.g. the static
# binary from Alpine's apk-tools-static package.
set -eu
cd "$(dirname "$0")/.."
OUT="${1:-dist}"
VERSION="314.72"
PKGREL="32"
APK="${APK_BIN:-apk}"
mkdir -p "$OUT"
OUT_ABS="$(cd "$OUT" && pwd)"

# Force package permissions regardless of build-host umask / source modes:
# apk preserves staged modes verbatim, and a 660 yamabiko.js (or 770 dirs)
# makes uhttpd return 403 for the LuCI view. Dirs 755, files 644,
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

make_apk() {
	# $1 package  $2 arch  $3 data-dir  $4 depends  $5 description  $6 postinst(optional)
	pkg="$1"; arch="$2"; data="$3"; depends="$4"; desc="$5"; postinst="${6:-}"; predeinstall="${8:-}"; postupgrade="${9:-}"
	outname="${7:-${pkg}-${VERSION}-r${PKGREL}.apk}"
	out="$OUT_ABS/$outname"
	normalize_perms "$data"
	set -- "$APK" mkpkg \
		--info "name:$pkg" \
		--info "version:${VERSION}-r${PKGREL}" \
		--info "arch:$arch" \
		--info "description:$desc" \
		--info "license:PolyForm-Noncommercial-1.0.0" \
		--info "maintainer:Chow's Muse" \
		--info "url:https://github.com/mirorr404/openwrt-yamabiko" \
		--info "depends:$depends" \
		--files "$data" \
		--output "$out"
	if [ -n "$postinst" ]; then
		set -- "$@" --script "post-install:$postinst"
	fi
	if [ -n "$predeinstall" ]; then
		set -- "$@" --script "pre-deinstall:$predeinstall"
	fi
	# apk runs post-install only on first install; upgrades and
	# same-version replacements run post-upgrade instead. Without
	# it, installing a fixed LuCI/core apk over an old one never
	# re-enabled or restarted the service.
	if [ -n "$postupgrade" ]; then
		set -- "$@" --script "post-upgrade:$postupgrade"
	fi
	"$@"
	echo "built $OUT/$outname"
}

# --- luci-app-yamabiko (noarch) ---
stage="$(mktemp -d)"
mkdir -p "$stage/data"
cp -r luci-app-yamabiko/root/. "$stage/data/"
mkdir -p "$stage/data/www/luci-static/resources/view"
cp luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r32.js \
   "$stage/data/www/luci-static/resources/view/"
# Same script for post-install and post-upgrade (apk runs only
# one of them; see make_apk). IPKG_INSTROOT is empty on a live
# root and "/" in some installers; both mean "really install".
cat > "$stage/post-install" <<'EOF'
#!/bin/sh
if [ -z "$IPKG_INSTROOT" ] || [ "$IPKG_INSTROOT" = "/" ]; then
	chmod 600 /etc/config/yamabiko 2>/dev/null
	# repair modes from older broken packages (uhttpd 403 on the view)
	chmod 755 /www/luci-static/resources/view 2>/dev/null
	chmod 644 /www/luci-static/resources/view/yamabiko-r32.js \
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
cat > "$stage/pre-deinstall" <<'EOF'
#!/bin/sh
/etc/init.d/yamabiko stop 2>/dev/null
/etc/init.d/yamabiko disable 2>/dev/null
exit 0
EOF
make_apk luci-app-yamabiko noarch "$stage/data" \
	"libc luci-base yamabiko kmod-tun ip-full iptables-nft curl ca-bundle" \
	"LuCI support for Yamabiko, the tsubasa VPN client" \
	"$stage/post-install" "luci-app-yamabiko-${VERSION}-r${PKGREL}.apk" "$stage/pre-deinstall" "$stage/post-install"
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
	cat > "$stage/core-post-install" <<'EOF2'
#!/bin/sh
if [ -z "$IPKG_INSTROOT" ] || [ "$IPKG_INSTROOT" = "/" ]; then
	if [ -x /etc/init.d/yamabiko ] && [ "$(uci -q get yamabiko.main.enabled)" = "1" ]; then
		logger -t yamabiko "core package installed/upgraded; restarting service"
		/etc/init.d/yamabiko restart 2>/dev/null
	fi
fi
exit 0
EOF2
	make_apk yamabiko "$arch" "$stage/data" \
		"libc kmod-tun ip-full iptables-nft curl ca-bundle" \
		"Yamabiko VPN client for tsubasa: TCP stream mode, split routing, LAN gateway" \
		"$stage/core-post-install" "yamabiko-${VERSION}-r${PKGREL}-${arch}.apk" "" "$stage/core-post-install"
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
