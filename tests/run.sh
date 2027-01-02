#!/bin/sh
# Local tests for openwrt-yamabiko r26-fix (no router needed).
# Fake UCI/curl/ip/iptables; real core -check when YAMABIKO_CORE
# points at a yamabiko 314.03 binary:
#   YAMABIKO_CORE=/path/to/yamabiko sh tests/run.sh
# All server addresses/passwords below are documentation dummies.
set -u
cd "$(dirname "$0")/.." || exit 1
ROOT="$(pwd)"
CTL="$ROOT/luci-app-yamabiko/root/usr/libexec/yamabiko-ctl"
LIB="$ROOT/luci-app-yamabiko/root/usr/libexec/yamabiko-lib"
PASS=0; FAIL=0
ok() { PASS=$((PASS + 1)); echo "ok - $1"; }
bad() { FAIL=$((FAIL + 1)); echo "FAIL - $1"; }
contains() { case "$1" in *"$2"*) return 0 ;; *) return 1 ;; esac; }
not_contains() { case "$1" in *"$2"*) return 1 ;; *) return 0 ;; esac; }

TMP="$(mktemp -d /tmp/yamabiko-r26fix-tests.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT INT TERM
BIN="$TMP/bin"; mkdir -p "$BIN" "$TMP/cfg"
cp tests/fake-uci "$BIN/uci"; chmod +x "$BIN/uci"
for c in iptables ip6tables; do
	cat > "$BIN/$c" <<'EOF'
#!/bin/sh
case "$*" in *"-S FORWARD"*) echo "-P FORWARD ACCEPT"; exit 0 ;; *) exit 1 ;; esac
EOF
	chmod +x "$BIN/$c"
done
cat > "$BIN/ip" <<'EOF'
#!/bin/sh
case "$*" in
	"route get"*) echo "1.1.1.1 via 192.168.1.1 dev eth0 src 192.168.1.2" ;;
esac
exit 0
EOF
cat > "$BIN/logread" <<'EOF'
#!/bin/sh
echo "daemon.info yamabiko: the exit takes streams"
EOF
# Fake ping/ping6: per-host avg/loss; FAKE_PING_SLEEP makes each
# call slow so the concurrency test can time parallel vs serial.
for c in ping ping6; do
cat > "$BIN/$c" <<'EOF'
#!/bin/sh
[ -n "${FAKE_PING_SLEEP:-}" ] && sleep "$FAKE_PING_SLEEP"
for last; do :; done
case "$last" in
	203.0.113.10) echo "3 packets transmitted, 2 received, 33% packet loss"
		echo "round-trip min/avg/max = 29.0/30.0/31.0 ms" ;;
	198.51.100.20) echo "3 packets transmitted, 3 received, 0% packet loss"
		echo "round-trip min/avg/max = 9.0/10.0/11.0 ms" ;;
	*) echo "3 packets transmitted, 0 received, 100% packet loss" ;;
esac
EOF
chmod +x "$BIN/$c"
done
cat > "$BIN/nslookup" <<'EOF'
#!/bin/sh
exit 0
EOF
# Fake curl: subscription fetch serves $FAKE_SUB_FILE; panel unix
# socket calls fail (core not running) unless FAKE_PANEL_JSON set.
cat > "$BIN/curl" <<'EOF'
#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do
	case "$1" in
		-o) out="$2"; shift 2 ;;
		--unix-socket) shift 2 ;;
		--max-time|--connect-timeout) shift 2 ;;
		-*) shift ;;
		*) url="$1"; shift ;;
	esac
done
case "$url" in
	*localhost/status)
		[ -n "${FAKE_PANEL_JSON:-}" ] && { printf '%s' "$FAKE_PANEL_JSON"; exit 0; }
		exit 1 ;;
	*localhost/*) exit 1 ;;
	*)
		[ -n "${FAKE_SUB_FILE:-}" ] && [ -f "$FAKE_SUB_FILE" ] || exit 1
		if [ -n "$out" ]; then cp "$FAKE_SUB_FILE" "$out"; else cat "$FAKE_SUB_FILE"; fi
		;;
esac
EOF
chmod +x "$BIN"/*
export PATH="$BIN:$PATH"
export FAKE_UCI_FILE="$TMP/yamabiko.conf"
export YAMABIKO_LIB="$LIB" YAMABIKO_CFG_DIR="$TMP/cfg"
export YAMABIKO_SOCK="$TMP/cfg/yamabiko.sock"
export YAMABIKO_STATS_FILE="$TMP/yamabiko-stats"
export YAMABIKO_STATS_STATE="$TMP/yamabiko-stats.state"
CORE="${YAMABIKO_CORE:-}"
export YAMABIKO_PATH="${CORE:-/bin/true}"

gen() { # gen <outfile>; sets GEN_OUT, returns gen_config rc
	GEN_OUT="$(sh -c '. "$1"; if gen_config "$2"; then echo "mode=$GEN_MODE chosen=$GEN_CHOSEN_NAME"; else echo "GEN_ERROR=$GEN_ERROR"; exit 1; fi' _ "$LIB" "$1" 2>&1)"
}
core_check() { # core_check <toml>
	[ -n "$CORE" ] || return 0
	TSUBASA_PASSWORD='dummy-pass' "$CORE" -check -config "$1" >/dev/null 2>&1
}

write_tun_config() {
	cat > "$FAKE_UCI_FILE" <<'EOF'
config yamabiko 'main'
	option enabled '1'
	option current 'bravo'
	option mode 'tun'
	option domestic 'cn'
	option tun_name 'yama0'
	option tun_addr '10.9.0.2/24'
	option paths '4'
	option transport 'udp'
	option fec '1'
	option obfs '1'
	option lan_gateway '1'
	option watchdog '1'
	option ipv6_mode 'warn'
	list rules 'suffix,example.com,direct'
	list rules 'domain,exact.example.org,proxy'
	list rules 'keyword,video,block'
	list rules 'list,my-list,direct'
	list rules 'geosite,netflix,fast'
	list rules 'cidr,203.0.113.0/24,block'
	list rules 'country,CN,direct'
	list rules 'port,443,proxy'
	list rules 'tcp,1-65535,proxy'
	list rules 'udp,123,direct'
	list rules 'device,192.168.1.50,ask'
	list rules 'suffix,other.example.net,alpha'
config server
	option name 'alpha'
	option address '203.0.113.10:15300'
	option password 'dummy-pass-a'
config server
	option name 'bravo'
	option address '198.51.100.20:15300'
	option password 'dummy-pass-b'
config lane
	option name 'fast'
	option node 'alpha'
EOF
}

# --- TUN multi-node failover config + rules + lanes + mesh ---
write_tun_config
if gen "$TMP/tun.toml"; then ok "gen TUN config"; else bad "gen TUN config: $GEN_OUT"; fi
toml="$(cat "$TMP/tun.toml")"
contains "$toml" 'active = "bravo"' && ok "active=current (failover base)" || bad "active=current"
contains "$toml" '#alpha' && contains "$toml" '#bravo' && ok "all servers are nodes" || bad "all servers are nodes"
contains "$toml" '[lanes]' && contains "$toml" 'fast = "alpha"' && ok "lanes emitted" || bad "lanes emitted"
contains "$toml" '[mesh]' && ok "mesh section emitted" || bad "mesh section"
contains "$toml" 'geosite,netflix,fast' && ok "rules emitted" || bad "rules emitted"
not_contains "$toml" 'socks-listen' && ok "no SOCKS listen in TUN mode" || bad "no SOCKS listen in TUN"
[ "$(stat -c %a "$TMP/tun.toml")" = "600" ] && ok "generated toml mode 600" || bad "generated toml mode 600"
core_check "$TMP/tun.toml" && ok "core -check TUN+rules+lanes+mesh" || bad "core -check TUN+rules+lanes+mesh"

# --- rule validation ---
sed -i "s/list rules 'suffix,example.com,direct'/list rules 'app,firefox,direct'/" "$FAKE_UCI_FILE"
gen "$TMP/x.toml" && bad "app rule rejected" || ok "app rule rejected"
write_tun_config
sed -i "s/list rules 'suffix,example.com,direct'/list rules 'suffix,example.com,ask'/" "$FAKE_UCI_FILE"
gen "$TMP/x.toml" && bad "ask on suffix rejected" || ok "ask on suffix rejected"
write_tun_config
sed -i "s/option node 'alpha'/option node 'ghost'/" "$FAKE_UCI_FILE"
gen "$TMP/x.toml" && bad "lane to missing server rejected" || ok "lane to missing server rejected"
write_tun_config
sed -i "s/option name 'bravo'/option name 'alpha'/" "$FAKE_UCI_FILE"
gen "$TMP/x.toml" && bad "duplicate server name rejected" || ok "duplicate server name rejected"

# --- SOCKS mode ---
write_tun_config
uci set yamabiko.main.mode='socks'
uci set yamabiko.main.socks_listen='0.0.0.0:1080'
uci set yamabiko.main.socks_allow='192.168.1.0/24'
uci set yamabiko.main.socks_no_key='192.168.1.50'
if gen "$TMP/socks.toml"; then ok "gen SOCKS config"; else bad "gen SOCKS config: $GEN_OUT"; fi
toml="$(cat "$TMP/socks.toml")"
contains "$toml" 'socks-listen = "0.0.0.0:1080"' && ok "socks listen emitted" || bad "socks listen"
contains "$toml" 'exits = ["main=198.51.100.20:15300"]' && ok "socks single exit = current" || bad "socks single exit"
not_contains "$toml" 'nodes =' && ok "no nodes in SOCKS (no failover)" || bad "no nodes in SOCKS"
not_contains "$toml" '[lanes]' && ok "no lanes in SOCKS" || bad "no lanes in SOCKS"
not_contains "$toml" '[gateway]' && ok "no gateway in SOCKS" || bad "no gateway in SOCKS"
not_contains "$toml" 'tun =' && ok "no TUN in SOCKS" || bad "no TUN in SOCKS"
contains "$toml" 'allow = ["192.168.1.0/24"]' && contains "$toml" 'no-key = ["192.168.1.50"]' \
	&& ok "socks allow/no-key emitted" || bad "socks allow/no-key"
core_check "$TMP/socks.toml" && ok "core -check SOCKS+rules+allow" || bad "core -check SOCKS"

# SOCKS device key via ctl (real core generates; fake otherwise)
if [ -n "$CORE" ]; then
	out="$(sh "$CTL" socks-key-new phone 2>&1)"
	contains "$out" 'yb_' && ok "socks-key-new shows key once" || bad "socks-key-new: $out"
	if gen "$TMP/socks2.toml"; then
		contains "$(cat "$TMP/socks2.toml")" '[socks-keys]' && ok "socks-keys emitted" || bad "socks-keys emitted"
		core_check "$TMP/socks2.toml" && ok "core -check SOCKS keys" || bad "core -check SOCKS keys"
	else
		bad "gen SOCKS with key: $GEN_OUT"
	fi
fi

# Open-proxy guard: 0.0.0.0 with no keys and no allow must block.
write_tun_config
uci set yamabiko.main.mode='socks'
uci set yamabiko.main.socks_listen='0.0.0.0:1080'
gen "$TMP/x.toml" && bad "open SOCKS proxy blocked" || ok "open SOCKS proxy blocked"
contains "$GEN_OUT" '开放代理' && ok "open proxy reason shown" || bad "open proxy reason"
uci set yamabiko.main.socks_listen='127.0.0.1:1080'
gen "$TMP/x.toml" && ok "loopback SOCKS without key allowed" || bad "loopback SOCKS allowed: $GEN_OUT"
core_check "$TMP/x.toml" && ok "core -check loopback SOCKS" || bad "core -check loopback SOCKS"

# --- link import ---
write_tun_config
cat > "$TMP/links.txt" <<'EOF'
tsubasa://dummy-pass-c@192.0.2.30:15300?transport=faketcp&obfs=tls#charlie
tsubasa://dummy-pass-a@203.0.113.10:15300#alpha-dup
tsubasa://dummy-pass-c@192.0.2.30:15300#charlie-again
not a link
tsubasa://@192.0.2.40:15300#nopass
tsubasa://dummy-pass-d@[2001:db8::1]:15300?look=quic&sni=www.example.org#delta%20node
EOF
out="$(sh "$CTL" import-links "$TMP/links.txt" 2>&1)"
contains "$out" '新增 2 台' && ok "import links added 2" || bad "import links: $out"
contains "$out" '重复跳过 2 台' && ok "import dedup (existing + batch)" || bad "import dedup: $out"
not_contains "$out" 'dummy-pass' && not_contains "$out" '192.0.2.30' \
	&& ok "import result masks address/password" || bad "import result masking"
uci -q show yamabiko | grep -q "name='charlie'" && ok "charlie in list" || bad "charlie in list"
uci -q show yamabiko | grep -q "transport='faketcp'" && ok "per-node transport kept" || bad "per-node transport"
uci -q show yamabiko | grep -q "name='delta node'" && ok "percent-decoded name" || bad "percent-decoded name"
if gen "$TMP/tun2.toml"; then
	core_check "$TMP/tun2.toml" && ok "core -check after import (look/quic node)" || bad "core -check after import"
else
	bad "gen after import: $GEN_OUT"
fi

# --- subscription import (plain + base64, manual only) ---
cat > "$TMP/sub.txt" <<'EOF'
tsubasa://dummy-pass-e@192.0.2.50:15300#echo
tsubasa://dummy-pass-c@192.0.2.30:15300#charlie
EOF
export FAKE_SUB_FILE="$TMP/sub.txt"
out="$(sh "$CTL" import-sub 'https://example.invalid/sub?token=dummy' 2>&1)"
contains "$out" '新增 1 台' && ok "subscription plain import" || bad "subscription plain: $out"
not_contains "$out" 'dummy-pass' && not_contains "$out" 'token' \
	&& ok "subscription result masks secrets" || bad "subscription masking"
# base64 subscription that drops echo: subscription node removed,
# manual nodes (alpha/bravo/charlie/delta) untouched.
printf 'tsubasa://dummy-pass-f@192.0.2.60:15300#foxtrot\n' | base64 > "$TMP/sub.b64"
export FAKE_SUB_FILE="$TMP/sub.b64"
out="$(sh "$CTL" import-sub-saved 2>&1)"
contains "$out" '新增 1 台' && ok "subscription base64 import" || bad "subscription base64: $out"
contains "$out" '移除已下架的订阅节点 1 台' && ok "vanished subscription node removed" || bad "vanished removal: $out"
uci -q show yamabiko | grep -q "name='alpha'" && ok "manual nodes preserved" || bad "manual nodes preserved"
uci -q show yamabiko | grep -q "name='echo'" && bad "echo removed" || ok "echo removed"
# Stock OpenWrt has no base64 applet: with base64 hidden from PATH
# the awk fallback must still import a base64 subscription (here
# also padding-less and line-wrapped, as many providers emit).
printf 'tsubasa://dummy-pass-g@192.0.2.70:15300#golf\ntsubasa://dummy-pass-f@192.0.2.60:15300#foxtrot\n' \
	| base64 | tr -d '=' > "$TMP/sub-nopad.b64"
export FAKE_SUB_FILE="$TMP/sub-nopad.b64"
NOB64="$TMP/nob64-bin"; mkdir -p "$NOB64"
for p in /usr/bin/* /bin/*; do
	n="${p##*/}"; [ "$n" = "base64" ] && continue
	[ -e "$NOB64/$n" ] || ln -s "$p" "$NOB64/$n" 2>/dev/null
done
out="$(PATH="$BIN:$NOB64" sh "$CTL" import-sub-saved 2>&1)"
contains "$out" '新增 1 台' && ok "base64 subscription import without base64 command (awk fallback)" \
	|| bad "base64 fallback import: $out"
uci -q show yamabiko | grep -q "name='golf'" && ok "golf imported via fallback" || bad "golf imported via fallback"
# Garbage that is neither plain links nor base64 still fails clean.
printf '!!!not-base64!!!\n' > "$TMP/sub-bad.txt"
export FAKE_SUB_FILE="$TMP/sub-bad.txt"
out="$(PATH="$BIN:$NOB64" sh "$CTL" import-sub-saved 2>&1)"
contains "$out" '没有 tsubasa:// 链接' && ok "invalid subscription rejected without base64 command" \
	|| bad "invalid subscription: $out"

# --- status masking ---
out="$(sh "$CTL" status 2>&1)"
contains "$out" 'server=bravo' && ok "status shows current name" || bad "status current: $out"
not_contains "$out" '198.51.100.20' && not_contains "$out" 'dummy-pass' \
	&& ok "status masks address/password" || bad "status masking"
contains "$out" 'subscription_saved=1' && ok "status subscription saved flag" || bad "status subscription"
not_contains "$out" 'token=dummy' && ok "status never echoes subscription URL" || bad "status sub URL leak"
contains "$out" 'mode_cfg=tun' && ok "status mode_cfg" || bad "status mode_cfg"

# --- diag counts, no secrets ---
out="$(sh "$CTL" diag 2>&1)"
contains "$out" '分流规则' && contains "$out" 'Lanes 1 个' && ok "diag rules/lanes counts" || bad "diag counts"
not_contains "$out" 'dummy-pass' && not_contains "$out" '198.51.100.20' \
	&& ok "diag masks secrets" || bad "diag masking"

# --- install scripts respect UCI enabled (no unconditional enable) ---
# Behavioural: run uci-defaults with init/migrate/rpcd faked out.
FAKEINIT="$TMP/fake-init"
printf '#!/bin/sh\necho "$1" >> "$FAKE_INIT_LOG"\n' > "$FAKEINIT"; chmod +x "$FAKEINIT"
run_uci_defaults() { # echoes init-script calls for current FAKE_UCI_FILE
	: > "$TMP/init.log"
	sed -e "s|/etc/init.d/yamabiko|$FAKEINIT|g" \
	    -e "s|/usr/libexec/yamabiko-migrate|true|g" \
	    -e "s|/etc/config/yamabiko|$FAKE_UCI_FILE|g" \
	    -e "s|/etc/init.d/rpcd|true|g" \
	    -e "s|/tmp/luci|$TMP/luci|g" \
	    "$ROOT/luci-app-yamabiko/root/etc/uci-defaults/99_luci-app-yamabiko" > "$TMP/uci-defaults.sh"
	FAKE_INIT_LOG="$TMP/init.log" sh "$TMP/uci-defaults.sh" >/dev/null 2>&1
	cat "$TMP/init.log"
}
cp "$ROOT/luci-app-yamabiko/root/etc/config/yamabiko" "$FAKE_UCI_FILE"
[ "$(run_uci_defaults)" = "enable" ] && ok "uci-defaults: fresh install (enabled=0, no servers) gets boot link" \
	|| bad "uci-defaults fresh install"
write_tun_config; uci set yamabiko.main.enabled='0'
[ -z "$(run_uci_defaults)" ] && ok "uci-defaults: existing config enabled=0 stays disabled" \
	|| bad "uci-defaults disabled stays disabled"
write_tun_config
[ "$(run_uci_defaults)" = "enable" ] && ok "uci-defaults: enabled=1 gets boot link" \
	|| bad "uci-defaults enabled=1"
# Static: postinst (ipk) and post-install/post-upgrade (apk) carry
# the same gated logic; every enable line sits in a gated branch
# (exactly two: enabled=1, and fresh-config), none unconditional.
for f in scripts/build-ipk.sh scripts/build-apk.sh; do
	enables="$(grep -c '/etc/init.d/yamabiko enable' "$ROOT/$f")"
	if grep -q 'yamabiko.main.enabled' "$ROOT/$f" && grep -q "=server" "$ROOT/$f" && [ "$enables" = "2" ]; then
		ok "$f: enable gated on UCI enabled / fresh config"
	else
		bad "$f: enable gated (enables=$enables)"
	fi
done

# --- r21: concurrent speedtest + core RTT/loss, status-panel ---
write_tun_config
sec="$(uci add yamabiko server)"
uci set "yamabiko.$sec.name=charlie"
uci set "yamabiko.$sec.address=192.0.2.99:15300"
uci set "yamabiko.$sec.password=dummy-pass-c"
python3 -c 'import socket,sys,time; sk=socket.socket(socket.AF_UNIX); sk.bind(sys.argv[1]); time.sleep(30)' \
	"$YAMABIKO_SOCK" &
SOCKPID=$!
sleep 1
export FAKE_PANEL_JSON='{"active":"bravo","stats":{"rtt_ms":12.5,"loss_pct":1.5}}'
t0="$(date +%s)"
out="$(FAKE_PING_SLEEP=2 sh "$CTL" speedtest 2>&1)"
elapsed=$(( $(date +%s) - t0 ))
[ "$elapsed" -lt 5 ] && ok "speedtest pings concurrently (${elapsed}s for 3x2s pings)" \
	|| bad "speedtest concurrency (${elapsed}s)"
contains "$out" "$(printf 'result=alpha\t30.0\t33')" && ok "speedtest alpha ms+loss" || bad "speedtest alpha: $out"
contains "$out" "$(printf 'result=bravo\t10.0\t0')" && ok "speedtest bravo ms+loss" || bad "speedtest bravo: $out"
contains "$out" "$(printf 'result=charlie\ttimeout\t100')" && ok "speedtest timeout+100% loss" || bad "speedtest charlie: $out"
contains "$out" 'core_rtt=12.5' && contains "$out" 'core_loss=1.5' && contains "$out" 'core_active=bravo' \
	&& ok "speedtest core RTT/loss/active" || bad "speedtest core lines: $out"
not_contains "$out" '203.0.113.10' && not_contains "$out" 'dummy-pass' \
	&& ok "speedtest masks address/password" || bad "speedtest masking"
out="$(sh "$CTL" status-panel 2>&1)"
contains "$out" '---panel---' && contains "$out" 'server=bravo' && contains "$out" '"active":"bravo"' \
	&& ok "status-panel combines status+panel in one exec" || bad "status-panel: $out"
kill "$SOCKPID" 2>/dev/null; rm -f "$YAMABIKO_SOCK"; unset FAKE_PANEL_JSON
out="$(sh "$CTL" status-panel 2>&1)"
contains "$out" '---panel---' && contains "$out" 'core not running' \
	&& ok "status-panel without core still returns status" || bad "status-panel no core: $out"

# --- r21: traffic history chart data + 90-day expiry ---
today="$(date +%F)"
d2="$(date -d "@$(( $(date +%s) - 2 * 86400 ))" +%F)"
d100="$(date -d "@$(( $(date +%s) - 100 * 86400 ))" +%F)"
printf '%s|alpha|100|200\n%s|alpha|10|20\n%s|alpha|1000|2000\n%s|bravo|300|400\n' \
	"$d100" "$d2" "$today" "$today" > "$YAMABIKO_STATS_FILE"
printf 'pend_rx=5\npend_tx=6\npend_date=%s\npend_server=bravo\n' "$today" > "$YAMABIKO_STATS_STATE"
out="$(sh "$CTL" stats-history 7 2>&1)"
[ "$(printf '%s\n' "$out" | wc -l)" = "7" ] && ok "stats-history 7 rows" || bad "stats-history 7 rows: $out"
contains "$out" "$(printf '%s\t1305\t2406' "$today")" && ok "stats-history today sums servers+pending" \
	|| bad "stats-history today: $out"
contains "$out" "$(printf '%s\t10\t20' "$d2")" && ok "stats-history past day" || bad "stats-history past: $out"
out="$(sh "$CTL" stats-history 30 2>&1)"
[ "$(printf '%s\n' "$out" | wc -l)" = "30" ] && ok "stats-history 30 rows" || bad "stats-history 30 rows"
out="$(sh "$CTL" stats-history 999 2>&1)"
[ "$(printf '%s\n' "$out" | wc -l)" = "30" ] && ok "stats-history bad days falls back to 30" || bad "stats-history fallback"
sh -c '. "$1"; prune_stats_file "$2"' _ "$LIB" "$YAMABIKO_STATS_FILE"
not_contains "$(cat "$YAMABIKO_STATS_FILE")" "$d100" && ok "prune drops >90-day stats" || bad "prune >90d"
contains "$(cat "$YAMABIKO_STATS_FILE")" "$today" && ok "prune keeps recent stats" || bad "prune keeps recent"
[ "$(stat -c %a "$YAMABIKO_STATS_FILE")" = "600" ] && ok "stats file mode 600 after prune" || bad "stats mode 600"
out="$(sh -c '. "$1"; stats_decode "$(stats_encode "a|b%c")"' _ "$LIB")"
[ "$out" = 'a|b%c' ] && ok "stats name encode/decode roundtrip" || bad "stats encode roundtrip: $out"
rm -f "$YAMABIKO_STATS_STATE"

# --- r21: server sort / batch delete / single-link export ---
write_tun_config
sec="$(uci add yamabiko server)"
uci set "yamabiko.$sec.name=charlie"
uci set "yamabiko.$sec.address=192.0.2.30:15300"
uci set "yamabiko.$sec.password=dummy-pass-c"
uci set "yamabiko.$sec.source=subscription"
uci set "yamabiko.$sec.transport=faketcp"
sec="$(uci add yamabiko server)"
uci set "yamabiko.$sec.name=aaa"
uci set "yamabiko.$sec.address=192.0.2.31:15300"
uci set "yamabiko.$sec.password=dummy-pass-d"
out="$(sh "$CTL" server-sort 2>&1)"
contains "$out" '已按名称排序 4 台' && ok "server-sort count" || bad "server-sort: $out"
order="$(uci -q show yamabiko | sed -n "s/.*\.name='\\([^']*\\)'/\\1/p" | grep -v '^fast$' | tr '\n' ' ')"
[ "$order" = "aaa alpha bravo charlie " ] && ok "server-sort order by name" || bad "server-sort order: $order"
[ "$(uci -q get yamabiko.main.current)" = "bravo" ] && ok "server-sort keeps current" || bad "server-sort current"
uci -q show yamabiko | grep -q "transport='faketcp'" && uci -q show yamabiko | grep -q "source='subscription'" \
	&& ok "server-sort preserves per-server options" || bad "server-sort preserves options"
out="$(sh "$CTL" export-link charlie 2>&1)"
contains "$out" 'tsubasa://dummy-pass-c@192.0.2.30:15300' && contains "$out" 'transport=faketcp' \
	&& contains "$out" '#charlie' && ok "export-link single tsubasa:// link" || bad "export-link: $out"
out="$(sh "$CTL" export-link ghost 2>&1)" && bad "export-link missing server fails" || ok "export-link missing server fails"
out="$(sh "$CTL" server-batch-delete bravo charlie 2>&1)"
contains "$out" '已删除 2 台' && contains "$out" '已改用「aaa」' \
	&& ok "batch-delete + current fallback" || bad "batch-delete: $out"
[ "$(uci -q get yamabiko.main.current)" = "aaa" ] && ok "batch-delete current=first remaining" || bad "batch-delete current"
uci -q show yamabiko | grep -q "name='alpha'" && ok "batch-delete keeps unselected" || bad "batch-delete keeps alpha"
uci -q show yamabiko | grep -q "name='bravo'" && bad "batch-delete removed bravo" || ok "batch-delete removed bravo"
out="$(sh "$CTL" server-batch-delete ghost 2>&1)" && bad "batch-delete no match fails" || ok "batch-delete no match fails"
if gen "$TMP/after-batch.toml"; then
	core_check "$TMP/after-batch.toml" && ok "core -check after sort/batch-delete" || bad "core -check after batch"
else
	bad "gen after sort/batch-delete: $GEN_OUT"
fi

# --- r21: LuCI tabs / server list first / single poll exec ---
js="$(cat "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
contains "$js" "s.tab('basic'" && contains "$js" "s.tab('socks'" \
	&& contains "$js" "s.tab('route'" && contains "$js" "s.tab('advanced'" \
	&& ok "LuCI settings tabs" || bad "LuCI settings tabs"
srv_line="$(grep -n "GridSection, 'server'" "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js" | cut -d: -f1)"
set_line="$(grep -n "NamedSection, 'main', 'yamabiko', _('设置')" "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js" | cut -d: -f1)"
[ "$srv_line" -lt "$set_line" ] && ok "server list before settings" || bad "server list order"
contains "$js" "ctl(['status-panel'])" && not_contains "$js" "ctl(['panel'])" \
	&& not_contains "$js" "ctl(['status'])" \
	&& ok "poll/load use one status-panel exec" || bad "single poll exec"
contains "$js" "ctl(['stats-history'" && contains "$js" "ctl(['server-sort'])" \
	&& contains "$js" "server-batch-delete" && contains "$js" "export-link" \
	&& ok "LuCI wires history/sort/batch/export-link" || bad "LuCI wiring"


# --- r22: DNS settings (r17 fields, core-314.03 validation) ---
# Defaults: no dns/names_* lists -> tunnel 1.1.1.1/8.8.8.8, and no
# [names] domestic/probe keys (core default), as in r21.
write_tun_config
if gen "$TMP/dns-default.toml"; then ok "gen DNS defaults"; else bad "gen DNS defaults: $GEN_OUT"; fi
toml="$(cat "$TMP/dns-default.toml")"
contains "$toml" 'dns = ["1.1.1.1", "8.8.8.8"]' && ok "default tunnel DNS 1.1.1.1/8.8.8.8" || bad "default tunnel DNS"
not_contains "$toml" 'domestic = [' && not_contains "$toml" 'probe = [' \
	&& ok "default domestic/probe omitted (core default)" || bad "default names keys omitted"
core_check "$TMP/dns-default.toml" && ok "core -check DNS defaults" || bad "core -check DNS defaults"
# Custom tunnel + domestic (IP + DoH) + probe (DoH).
write_tun_config
sed -i "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist dns '9.9.9.9'\n\tlist dns '149.112.112.112'\n\tlist names_domestic '223.5.5.5'\n\tlist names_domestic 'https://119.29.29.29/dns-query'\n\tlist names_probe 'https://8.8.8.8/dns-query'|" "$FAKE_UCI_FILE"
if gen "$TMP/dns-custom.toml"; then ok "gen custom DNS"; else bad "gen custom DNS: $GEN_OUT"; fi
toml="$(cat "$TMP/dns-custom.toml")"
contains "$toml" 'dns = ["9.9.9.9", "149.112.112.112"]' && ok "custom tunnel DNS emitted" || bad "custom tunnel DNS"
contains "$toml" 'domestic = ["223.5.5.5", "https://119.29.29.29/dns-query"]' \
	&& ok "domestic DNS IP+DoH emitted" || bad "domestic DNS emitted"
contains "$toml" 'probe = ["https://8.8.8.8/dns-query"]' && ok "probe DoH emitted" || bad "probe DoH emitted"
core_check "$TMP/dns-custom.toml" && ok "core -check custom DNS + DoH" || bad "core -check custom DNS + DoH"
# Diag summarises counts/defaults without echoing custom values.
out="$(sh "$CTL" diag 2>&1)"
contains "$out" 'DNS 设置：隧道自定义 2 个，国内自定义 2 个，探测自定义 1 个' \
	&& ok "diag DNS counts" || bad "diag DNS counts: $out"
not_contains "$out" '9.9.9.9' && not_contains "$out" '223.5.5.5' \
	&& ok "diag does not echo custom DNS values" || bad "diag DNS masking"
# SOCKS mode carries the same DNS settings (as in r17).
uci set yamabiko.main.mode='socks'
if gen "$TMP/dns-socks.toml"; then ok "gen SOCKS custom DNS"; else bad "gen SOCKS custom DNS: $GEN_OUT"; fi
contains "$(cat "$TMP/dns-socks.toml")" 'dns = ["9.9.9.9", "149.112.112.112"]' \
	&& contains "$(cat "$TMP/dns-socks.toml")" 'probe = ["https://8.8.8.8/dns-query"]' \
	&& ok "SOCKS DNS emitted" || bad "SOCKS DNS emitted"
core_check "$TMP/dns-socks.toml" && ok "core -check SOCKS custom DNS + DoH" || bad "core -check SOCKS DNS"
# Invalid values: hard error naming the field, never silently dropped.
dns_reject() { # dns_reject <sed-expr> <field-label> <test-name>
	write_tun_config
	sed -i "$1" "$FAKE_UCI_FILE"
	if gen "$TMP/dns-bad.toml"; then bad "$3 (accepted)"; else
		contains "$GEN_OUT" "$2" && contains "$GEN_OUT" '已阻止启动' \
			&& ok "$3" || bad "$3 (wrong error: $GEN_OUT)"
	fi
}
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist dns 'https://1.1.1.1/dns-query'|" \
	'隧道 DNS 填错' "tunnel DNS DoH rejected"
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist dns '2606:4700:4700::1111'|" \
	'隧道 DNS 填错' "tunnel DNS IPv6 rejected"
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist dns '999.1.1.1'|" \
	'隧道 DNS 填错' "tunnel DNS bad IPv4 rejected"
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist names_domestic 'https://dns.alidns.com/dns-query'|" \
	'国内 DNS 填错' "domestic DoH hostname rejected (core needs IP host)"
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist names_domestic '2400:3200::1'|" \
	'国内 DNS 填错' "domestic DNS IPv6 rejected"
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist names_domestic '223.5.5.5/32'|" \
	'国内 DNS 填错' "domestic DNS CIDR rejected"
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist names_probe 'https://'|" \
	'探测 DNS 填错' "probe bare https:// rejected"
dns_reject "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist names_probe 'not-an-ip'|" \
	'探测 DNS 填错' "probe garbage rejected"
# valid_dns_entry unit checks: DoH port/query forms core accepts,
# out-of-range port and quote injection rejected.
for v in '223.5.5.5' 'https://223.5.5.5/dns-query' 'https://223.5.5.5:8443/dns-query' \
		'https://223.5.5.5/dns-query?x=1' 'https://223.5.5.5'; do
	sh -c '. "$1"; valid_dns_entry "$2"' _ "$LIB" "$v" \
		&& ok "valid_dns_entry accepts $v" || bad "valid_dns_entry accepts $v"
done
for v in 'https://223.5.5.5:99999/dns-query' 'https://223.5.5.5:0/dns-query' \
		'https://999.5.5.5/dns-query' '223.5.5.5"'; do
	sh -c '. "$1"; valid_dns_entry "$2"' _ "$LIB" "$v" \
		&& bad "valid_dns_entry rejects $v" || ok "valid_dns_entry rejects $v"
done
# LuCI wiring: three DynamicLists on the route tab + validator.
js="$(cat "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
contains "$js" "taboption('route', form.DynamicList, 'dns'" \
	&& contains "$js" "taboption('route', form.DynamicList, 'names_domestic'" \
	&& contains "$js" "taboption('route', form.DynamicList, 'names_probe'" \
	&& contains "$js" 'function isDnsEntry' && contains "$js" '分流 / DNS' \
	&& ok "LuCI DNS settings wired" || bad "LuCI DNS wiring"

# --- r23: link/subscription import only in advanced tab ---
js="$(cat "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
n_import="$(grep -c "'_import_links'" "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
contains "$js" "taboption('advanced', form.TextValue, '_import_links'" \
	&& contains "$js" "taboption('advanced', form.Value, '_sub_url'" \
	&& not_contains "$js" "TypedSection, 'yamabiko', _('导入链接" \
	&& [ "$(grep -c "taboption('advanced', form\..*'_do_import_links'\|taboption('advanced', form\..*'_do_import_sub'" "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")" = "2" ] \
	&& ok "import/subscription only in advanced tab" || bad "import/subscription placement"

# --- r24: page-wide dedup ---
js="$(cat "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
for gone in "服务器管理" "_mgmt_server" "_do_update_sub" "TypedSection, 'yamabiko', _('生成 SOCKS 密钥')" \
	"Machines（机器网络）" "TypedSection, 'yamabiko', _('导入"; do
	not_contains "$js" "$gone" && ok "dedup absent: $gone" || bad "dedup absent: $gone"
done
contains "$js" "taboption('machines', form.Button, '_mesh_new'" \
	&& contains "$js" "taboption('advanced', form.Button, '_export'" \
	&& contains "$js" "taboption('advanced', form.Button, '_import'" \
	&& contains "$js" "_do_import_sub', '');" \
	&& contains "$js" "拉取 / 更新订阅" \
	&& ok "machines/backup/subscription single home" || bad "dedup placement"
# every form.Button has an empty row label (text only on the button)
n_btn="$(grep -c 'form.Button' "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
n_btn_empty="$(grep -c "form.Button, '_[a-z0-9_]*', '');" "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
[ "$n_btn" = "$n_btn_empty" ] && ok "all $n_btn buttons label-deduped" \
	|| bad "button labels: $n_btn_empty/$n_btn empty"
# section headings: no duplicate titles
n_sec="$(grep -c "m.section(form" "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
[ "$n_sec" = "4" ] && ok "4 sections (status/list/actions+selector/settings; lanes/keys in tabs)" \
	|| bad "section count $n_sec"

# --- r25/r26: layout (status top, list+selector adjacent, grouped
# buttons, mobile CSS; function/UCI/backend unchanged) ---
jsf="$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js"
js="$(cat "$jsf")"
ln() { grep -n "$1" "$jsf" | head -1 | cut -d: -f1; }
[ "$(ln "'_status'")" -lt "$(ln "GridSection, 'server'")" ] \
	&& [ "$(ln "GridSection, 'server'")" -lt "$(ln "'_server_sort'")" ] \
	&& [ "$(ln "'_server_sort'")" -lt "$(ln "'_batch_delete'")" ] \
	&& [ "$(ln "'_batch_delete'")" -lt "$(ln "'_speedtest'")" ] \
	&& [ "$(ln "'_speedtest'")" -lt "$(ln "form.Flag, 'enabled'")" ] \
	&& [ "$(ln "form.ListValue, 'current'")" -lt "$(ln "NamedSection, 'main', 'yamabiko', _('设置')")" ] \
	&& ok "layout order: status > server list > sort/batch/speedtest > enable/current > settings" \
	|| bad "layout order"
contains "$js" "s.option(form.Flag, 'enabled'" \
	&& contains "$js" "s.option(form.ListValue, 'current'" \
	&& not_contains "$js" "taboption('basic', form.Flag, 'enabled'" \
	&& not_contains "$js" "taboption('basic', form.ListValue, 'current'" \
	&& ok "enable/current selector row adjacent to list (same UCI fields)" \
	|| bad "selector placement"
contains "$js" "'_layout_css'" && contains "$js" 'yb-status-main' \
	&& contains "$js" 'yb-items' && contains "$js" 'yb-muted' \
	&& contains "$js" 'yb-warn' && contains "$js" 'warns.forEach' \
	&& ok "compact status lines + warnings only on problems" || bad "compact status"
contains "$js" 'overflow-x:auto' && contains "$js" 'min-height:38px' \
	&& contains "$js" 'min-height:36px' && contains "$js" 'max-width:640px' \
	&& contains "$js" '.yb-btnrow{display:flex;flex-wrap:wrap' \
	&& contains "$js" "'_speedtest'])"  \
	&& contains "$js" 'overflow-wrap:anywhere' \
	&& ok "mobile CSS: tab scroll, touch height, grouped buttons, no overflow" \
	|| bad "mobile CSS"
[ "$(grep -c "inputstyle = 'apply'" "$jsf")" = "5" ] \
	&& contains "$js" "o.inputtitle = _('重启服务');" \
	&& ok "primary style only on restart/import/sub/join/keygen" || bad "primary buttons"
contains "$js" "form.DummyValue, 'source'" && grep -A1 "form.DummyValue, 'source'" "$jsf" | grep -q 'modalonly' \
	&& ok "server source column moved to edit modal (narrow table)" || bad "source modalonly"
[ "$(ln "s.tab('basic'")" -lt "$(ln "s.tab('socks'")" ] \
	&& [ "$(ln "s.tab('socks'")" -lt "$(ln "s.tab('route'")" ] \
	&& [ "$(ln "s.tab('route'")" -lt "$(ln "s.tab('machines'")" ] \
	&& [ "$(ln "s.tab('machines'")" -lt "$(ln "s.tab('advanced'")" ] \
	&& [ "$(ln "taboption('basic', form.ListValue, 'mode'")" -lt "$(ln "taboption('basic', form.Value, 'tun_addr'")" ] \
	&& ok "tab order + basic fields by frequency (mode first, tun_addr last)" \
	|| bad "tab/field order"
not_contains "$js" '<link' && not_contains "$js" 'cdn' \
	&& ok "no external CSS/JS" || bad "external CSS/JS"
grep -q '^PKG_RELEASE:=39' "$ROOT/luci-app-yamabiko/Makefile" \
	&& grep -q '^PKG_RELEASE:=39' "$ROOT/yamabiko/Makefile" \
	&& grep -q '^PKGREL="39"' "$ROOT/scripts/build-ipk.sh" \
	&& grep -q '^PKGREL="39"' "$ROOT/scripts/build-apk.sh" \
	&& ok "version r39 synced (Makefiles + build scripts)" || bad "version sync"

# --- r26: screenshot fixes (button rows, lanes/keys in tabs,
# slim status) ---
contains "$js" "groupRow(['_restart', '_diag', '_log'" \
	&& contains "$js" "groupRow(['_server_sort', '_batch_delete', '_speedtest'])" \
	&& contains "$js" "groupRow(['_mesh_new', '_mesh_join', '_mesh_leave'])" \
	&& contains "$js" "groupRow(['_export', '_import'])" \
	&& contains "$js" "groupRow(['_key_name', '_key_new'], 'yb-keygen')" \
	&& contains "$js" "row.appendChild(wrap)" \
	&& not_contains "$js" "row.appendChild(el)" \
	&& ok "buttons moved into flex rows after render" || bad "button rows"
contains "$js" "taboption('route', form.SectionValue, '_lanes'" \
	&& contains "$js" "taboption('socks', form.SectionValue, '_socks_keys'" \
	&& contains "$js" "taboption('socks', form.Button, '_key_new'" \
	&& not_contains "$js" "m.section(form.GridSection, 'lane'" \
	&& not_contains "$js" "m.section(form.GridSection, 'sockskey'" \
	&& ok "lanes in route tab, socks keys+keygen in socks tab" || bad "lanes/keys tabs"
not_contains "$js" "'PID '" && not_contains "$js" "核心流量" \
	&& not_contains "$js" "最低延迟" && not_contains "$js" "st.addr" \
	&& contains "$js" "split(' (')[0]" && contains "$js" "'路径 ' + panel.paths.length" \
	&& ok "status slim: no addr/PID/core-traffic/min-rtt/per-path" || bad "slim status"

# --- banned r17/r18 extras stay out ---
all="$(cat "$CTL" "$LIB" "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js" \
	"$ROOT/luci-app-yamabiko/root/etc/init.d/yamabiko" "$ROOT/luci-app-yamabiko/root/etc/config/yamabiko")"
for banned in 'hot-apply' 'POST /switch' 'kill_switch' 'update_check' \
	'export-encrypted' 'history_snapshot' 'history-rollback' 'check-update' \
	'ctl-ro' '无缝切换' '热应用'; do
	not_contains "$all" "$banned" && ok "absent: $banned" || bad "absent: $banned"
done
# switch is restart-based (r16): no panel call in cmd_switch
sw="$(sed -n '/^cmd_switch()/,/^}/p' "$CTL")"
not_contains "$sw" 'panel_post' && contains "$sw" 'restart' \
	&& ok "switch restarts service (no hot switch)" || bad "switch restart-based"

# --- r26-fix: disable actually stops (no LuCI rollback apply) ---
init="$(cat "$ROOT/luci-app-yamabiko/root/etc/init.d/yamabiko")"
contains "$js" "handleSaveApply: function(ev, mode)" \
	&& contains "$js" "callUciCommit('yamabiko')" \
	&& contains "$js" "ctl(['set-enabled', want])" \
	&& contains "$(cat "$ROOT/luci-app-yamabiko/root/usr/libexec/yamabiko-ctl")" 'set-enabled)' \
	&& not_contains "$js" "ui.changes.apply" \
	&& contains "$js" "m.section(form.NamedSection, 'main', 'yamabiko', '')" \
	&& ok "save&apply commits directly, stop when disabled; enabled on NamedSection" \
	|| bad "r26-fix save-apply stop"
contains "$init" 'disabled in UCI, stopping service' \
	&& contains "$init" 'reload_service()' \
	&& ok "reload disabled = stop only" || bad "r26-fix reload stop"

# --- r30: enable toggle applies immediately + cache-busted view ---
contains "$js" "o.onchange = function(ev, section_id, value)" \
	&& contains "$js" "ctl(['set-enabled', want])" \
	&& contains "$js" '[data-name="enabled"] input[type="checkbox"]' \
	&& contains "$js" "（r39）" \
	&& [ -f "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js" ] \
	&& contains "$(cat "$ROOT/luci-app-yamabiko/root/usr/share/luci/menu.d/luci-app-yamabiko.json")" '"path": "yamabiko-r39"' \
	&& ok "r30 toggle immediate, robust selector, renamed view (cache bust)" \
	|| bad "r30 immediate toggle"


# --- r32: ads blocking (core 314.72 [ads] level/lists/allow) ---
# Default (no ads_* in UCI): no [ads] section, old behaviour.
write_tun_config
if gen "$TMP/ads-default.toml"; then ok "gen ads defaults"; else bad "gen ads defaults: $GEN_OUT"; fi
not_contains "$(cat "$TMP/ads-default.toml")" '[ads]' \
	&& ok "default emits no [ads]" || bad "default emits no [ads]"
core_check "$TMP/ads-default.toml" && ok "core -check ads defaults" || bad "core -check ads defaults"
# Explicit off with no lists/allow: still no [ads].
write_tun_config
sed -i "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\toption ads_level 'off'|" "$FAKE_UCI_FILE"
if gen "$TMP/ads-off.toml"; then ok "gen ads off"; else bad "gen ads off: $GEN_OUT"; fi
not_contains "$(cat "$TMP/ads-off.toml")" '[ads]' \
	&& ok "off + no lists/allow emits no [ads]" || bad "off emits no [ads]"
# standard + custom lists + allow: emitted and core-checked.
write_tun_config
sed -i "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\toption ads_level 'standard'\n\tlist ads_lists 'https://example.com/ads.txt'\n\tlist ads_lists '/etc/yamabiko-ads.txt'\n\tlist ads_allow 'example.com'\n\tlist ads_allow 'cdn.example.org'|" "$FAKE_UCI_FILE"
if gen "$TMP/ads-standard.toml"; then ok "gen ads standard+lists+allow"; else bad "gen ads standard: $GEN_OUT"; fi
toml="$(cat "$TMP/ads-standard.toml")"
contains "$toml" '[ads]' && contains "$toml" 'level = "standard"' \
	&& contains "$toml" 'lists = ["https://example.com/ads.txt", "/etc/yamabiko-ads.txt"]' \
	&& contains "$toml" 'allow = ["example.com", "cdn.example.org"]' \
	&& ok "[ads] standard+lists+allow emitted" || bad "[ads] emitted: $toml"
core_check "$TMP/ads-standard.toml" && ok "core -check ads standard+lists+allow" || bad "core -check ads standard"
# Diag: level + counts only, list URL / allow domain not echoed.
out="$(sh "$CTL" diag 2>&1)"
contains "$out" '广告拦截：标准，自定义列表 2 个，放行域名 2 个' \
	&& ok "diag ads level+counts" || bad "diag ads: $out"
not_contains "$out" 'example.com/ads.txt' && not_contains "$out" 'cdn.example.org' \
	&& ok "diag does not echo ads lists/allow" || bad "diag ads masking"
# off but lists present: section emitted (lists take effect).
write_tun_config
sed -i "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\tlist ads_lists 'https://example.com/ads.txt'|" "$FAKE_UCI_FILE"
if gen "$TMP/ads-listsonly.toml"; then ok "gen ads lists-only"; else bad "gen ads lists-only: $GEN_OUT"; fi
contains "$(cat "$TMP/ads-listsonly.toml")" '[ads]' \
	&& contains "$(cat "$TMP/ads-listsonly.toml")" 'level = "off"' \
	&& ok "lists-only emits [ads] level off" || bad "lists-only [ads]"
core_check "$TMP/ads-listsonly.toml" && ok "core -check ads lists-only" || bad "core -check ads lists-only"
# ultra alone: emitted.
write_tun_config
sed -i "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\toption ads_level 'ultra'|" "$FAKE_UCI_FILE"
if gen "$TMP/ads-ultra.toml"; then ok "gen ads ultra"; else bad "gen ads ultra: $GEN_OUT"; fi
contains "$(cat "$TMP/ads-ultra.toml")" 'level = "ultra"' \
	&& ok "[ads] ultra emitted" || bad "[ads] ultra"
core_check "$TMP/ads-ultra.toml" && ok "core -check ads ultra" || bad "core -check ads ultra"
# Illegal level: hard error, startup blocked.
write_tun_config
sed -i "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\toption ads_level 'max'|" "$FAKE_UCI_FILE"
if gen "$TMP/ads-bad.toml"; then bad "ads illegal level rejected (accepted)"; else
	contains "$GEN_OUT" '广告拦截等级不合法' && contains "$GEN_OUT" '已阻止启动' \
		&& ok "ads illegal level rejected" || bad "ads illegal level (wrong error: $GEN_OUT)"
fi
# Quote in list/allow entry: hard error.
write_tun_config
sed -i "s|option ipv6_mode 'warn'|option ipv6_mode 'warn'\n\toption ads_level 'standard'\n\tlist ads_allow 'exa\"mple.com'|" "$FAKE_UCI_FILE"
if gen "$TMP/ads-bad2.toml"; then bad "ads allow quote rejected (accepted)"; else
	contains "$GEN_OUT" '广告放行域名含非法字符' && contains "$GEN_OUT" '已阻止启动' \
		&& ok "ads allow quote rejected" || bad "ads allow quote (wrong error: $GEN_OUT)"
fi
# LuCI wiring: dropdown + two DynamicLists on the route tab.
js="$(cat "$ROOT/luci-app-yamabiko/htdocs/luci-static/resources/view/yamabiko-r39.js")"
contains "$js" "taboption('route', form.ListValue, 'ads_level'" \
	&& contains "$js" "o.value('standard'" && contains "$js" "o.value('ultra'" \
	&& contains "$js" "taboption('route', form.DynamicList, 'ads_lists'" \
	&& contains "$js" "taboption('route', form.DynamicList, 'ads_allow'" \
	&& ok "LuCI ads fields wired" || bad "LuCI ads wiring"

# --- r39: manual routing (core 314.75 [route] auto=false) ---
# Default (no route_auto in UCI): no auto key, gateway as before.
write_tun_config
if gen "$TMP/route-default.toml"; then ok "gen route defaults"; else bad "gen route defaults: $GEN_OUT"; fi
not_contains "$(cat "$TMP/route-default.toml")" 'auto = false' \
	&& ok "default emits no route auto" || bad "default emits route auto"
core_check "$TMP/route-default.toml" && ok "core -check route defaults" || bad "core -check route defaults"
# route_auto=0: auto=false emitted, gateway forced off, core-checked.
write_tun_config
sed -i "s|option lan_gateway '1'|option lan_gateway '1'\n\toption route_auto '0'|" "$FAKE_UCI_FILE"
if gen "$TMP/route-manual.toml"; then ok "gen route manual"; else bad "gen route manual: $GEN_OUT"; fi
toml="$(cat "$TMP/route-manual.toml")"
contains "$toml" 'auto = false' && contains "$toml" 'enabled = false' \
	&& ok "manual routing emits auto=false + gateway off" || bad "manual routing emitted: $toml"
core_check "$TMP/route-manual.toml" && ok "core -check route manual" || bad "core -check route manual"
# LuCI wiring: flag on basic tab, TUN only.
contains "$js" "taboption('basic', form.Flag, 'route_auto'" \
	&& ok "LuCI route_auto field wired" || bad "LuCI route_auto wiring"

echo "---"
echo "PASS=$PASS FAIL=$FAIL"
[ "$FAIL" = "0" ]
