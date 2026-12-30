#!/bin/sh
# Build .apk packages for OpenWrt 25.12+ (apk package manager).
# OpenWrt 24.10 and older use .ipk instead; see scripts/build-ipk.sh.
# Usage:
# APK_BIN must be apk-tools 3.x (apk mkpkg, ADB format), e.g. the static
# binary from Alpine's apk-tools-static package.
set -eu
cd "$(dirname "$0")/.."
OUT="${1:-dist}"
VERSION="313.91"
PKGREL="8"
APK="${APK_BIN:-apk}"
mkdir -p "$OUT"
OUT_ABS="$(cd "$OUT" && pwd)"

make_apk() {
	# $1 package  $2 arch  $3 data-dir  $4 depends  $5 description  $6 postinst(optional)
	pkg="$1"; arch="$2"; data="$3"; depends="$4"; desc="$5"; postinst="${6:-}"; predeinstall="${8:-}"
	outname="${7:-${pkg}-${VERSION}-r${PKGREL}.apk}"
	out="$OUT_ABS/$outname"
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
	"$@"
	echo "built $OUT/$outname"
}

# --- luci-app-yamabiko (noarch) ---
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
cat > "$stage/post-install" <<'EOF'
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
cat > "$stage/pre-deinstall" <<'EOF'
#!/bin/sh
/etc/init.d/yamabiko stop 2>/dev/null
/etc/init.d/yamabiko disable 2>/dev/null
exit 0
EOF
make_apk luci-app-yamabiko noarch "$stage/data" \
	"libc luci-base kmod-tun ip-full iptables-nft iptables-mod-conntrack-extra curl ca-bundle" \
	"LuCI support for Yamabiko, the tsubasa VPN client" \
	"$stage/post-install" "luci-app-yamabiko-${VERSION}-r${PKGREL}.apk" "$stage/pre-deinstall"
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
	make_apk yamabiko "$arch" "$stage/data" \
		"libc kmod-tun ip-full iptables-nft iptables-mod-conntrack-extra curl ca-bundle" \
		"Yamabiko VPN client for tsubasa: TCP stream mode, split routing, LAN gateway" \
		"" "yamabiko-${VERSION}-r${PKGREL}-${arch}.apk"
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
