'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require uci';
'require poll';
'require rpc';

var callUciCommit = rpc.declare({
	object: 'uci',
	method: 'commit',
	params: [ 'config' ]
});

function ctl(args) {
	return fs.exec('/usr/libexec/yamabiko-ctl', args).then(function(res) {
		return (res.stdout || '') + (res.stderr || '');
	});
}

/* ctl status-panel: status key=value lines, a ---panel--- marker,
 * then the core panel JSON. One rpcd exec per poll instead of two. */
function parseStatusPanel(text) {
	var parts = String(text || '').split('\n---panel---\n');
	var st = {};
	(parts[0] || '').split('\n').forEach(function(line) {
		var i = line.indexOf('=');
		if (i > 0) st[line.substring(0, i)] = line.substring(i + 1);
	});
	var panel = null;
	try { panel = JSON.parse(parts[1] || 'null'); } catch (e) {}
	if (panel && panel.error) panel = null;
	return { st: st, panel: panel };
}

function esc(s) {
	return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) {
		return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
	});
}

function humanBytes(n) {
	n = parseInt(n, 10);
	if (isNaN(n)) return '-';
	var u = ['B', 'KiB', 'MiB', 'GiB', 'TiB'], i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return (i ? n.toFixed(1) : n) + ' ' + u[i];
}

function humanUptime(s) {
	s = parseInt(s, 10);
	if (isNaN(s) || s < 0) return '';
	if (s < 60) return s + ' 秒';
	if (s < 3600) return Math.floor(s / 60) + ' 分钟';
	if (s < 86400) return Math.floor(s / 3600) + ' 小时 ' + Math.floor(s % 3600 / 60) + ' 分';
	return Math.floor(s / 86400) + ' 天 ' + Math.floor(s % 86400 / 3600) + ' 小时';
}

function notify(text) {
	ui.addNotification(null, E('p', text), 'info');
}

function closeButton() {
	return E('div', { 'class': 'right' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.hideModal
		}, _('关闭'))
	]);
}

/* Mask a server address for table/status display only. This is used
 * exclusively by textvalue(); cfgvalue() and the modal edit form keep
 * using the real UCI value, so saving never writes the mask back. */
function maskAddress(value) {
	var addr = String(value || '').trim();
	var host = addr, port = '', m;
	if (!addr)
		return '';

	if (addr.charAt(0) === '[') {
		m = addr.match(/^\[([^\]]+)\](?::([0-9]+))?$/);
		if (m) {
			host = m[1];
			port = m[2] || '';
		}
	} else {
		m = addr.match(/^(.+):([0-9]+)$/);
		/* A bare IPv6 address has several colons and no port. */
		if (m && m[1].indexOf(':') === -1) {
			host = m[1];
			port = m[2];
		}
	}

	var masked;
	if (/^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/.test(host)) {
		var parts = host.split('.');
		masked = parts[0] + '.' + parts[1] + '.*.*';
	} else if (host.indexOf(':') !== -1) {
		var first = host.split(':')[0];
		masked = first ? first + ':****' : '****';
	} else if (host.indexOf('.') !== -1) {
		masked = host.split('.')[0] + '.***';
	} else {
		masked = host.charAt(0) + '***';
	}
	return masked + (port ? ':****' : '');
}

/* Mask IPs/domains inside panel JSON for screenshot safety:
 * IPv4 a.b.*.*, IPv6 first:****, domain first-label.*** .
 * Server names and ordinary words are left alone. */
function maskText(str) {
	return String(str == null ? '' : str)
		.replace(/\b(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b/g, '$1.$2.*.*')
		.replace(/\b([0-9a-fA-F]{1,4}):[0-9a-fA-F:]{2,}\b/g, '$1:****')
		.replace(/\b([A-Za-z0-9-]{2,})\.([A-Za-z0-9-]+\.)+(com|net|org|io|cn|me|info|xyz|top|site|online|cc|tv|gov|edu)\b/gi, '$1.***');
}

function maskDeep(v) {
	if (Array.isArray(v)) return v.map(maskDeep);
	if (v && typeof v === 'object') {
		var out = {};
		Object.keys(v).forEach(function(k) {
			out[k] = /pass|key|token|secret/i.test(k) ? '••••' : maskDeep(v[k]);
		});
		return out;
	}
	if (typeof v === 'string') return maskText(v);
	return v;
}

/* Pretty-print panel data, truncated to 50 entries with a total. */
function formatPanel(list, emptyText) {
	if (!Array.isArray(list) || !list.length) return emptyText;
	var shown = list.slice(0, 50);
	var head = '共 ' + list.length + ' 条' +
		(list.length > 50 ? '，只显示前 50 条' : '') + '（地址/域名已掩码）\n';
	return head + JSON.stringify(maskDeep(shown), null, 2);
}

function isIPv4(v) {
	var m = String(v).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	return !!m && m.slice(1).every(function(x) { return parseInt(x, 10) <= 255; });
}
function isIpCidr(v, cidrRequired) {
	v = String(v || '').trim();
	var parts = v.split('/');
	if (parts.length > 2) return false;
	if (cidrRequired && parts.length !== 2) return false;
	var ip = parts[0], max = 32;
	if (ip.indexOf(':') !== -1) {
		if (!/^[0-9a-fA-F:.]+$/.test(ip)) return false;
		max = 128;
	} else if (!isIPv4(ip)) return false;
	if (parts.length === 2) {
		if (!/^\d{1,3}$/.test(parts[1]) || parseInt(parts[1], 10) > max) return false;
	}
	return true;
}
/* Domestic/probe DNS entry: IPv4, or https://<IPv4>[:port][/path]
 * DoH. Core 314.03 rejects IPv6/CIDR/hostname DoH hosts there, so
 * the UI rejects them up front (yamabiko-lib checks again). */
function isDnsEntry(v) {
	v = String(v || '').trim();
	if (isIPv4(v)) return true;
	var m = v.match(/^https:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{1,5}))?(?:[/?][A-Za-z0-9.:/_~%&=+-]*)?$/);
	if (!m || !isIPv4(m[1])) return false;
	if (m[2]) {
		var port = parseInt(m[2], 10);
		if (port < 1 || port > 65535) return false;
	}
	return true;
}
/* DynamicList validator factory: checks every entry, accepts the
 * array or single-string form LuCI may pass. */
function listValidator(check, msg) {
	return function(section_id, value) {
		var vals = Array.isArray(value) ? value : (value ? [value] : []);
		for (var i = 0; i < vals.length; i++) {
			if (vals[i] && !check(String(vals[i]).trim()))
				return msg + '：「' + vals[i] + '」';
		}
		return true;
	};
}

return view.extend({
	/* Save & Apply without LuCI's rollback apply (r26-fix, same fix
	 * as r28): stopping the TUN tears down forwarding/NAT, which
	 * can break the apply-confirm poll; LuCI then rolls the config
	 * back to enabled=1 and the service keeps running (reported:
	 * unchecking 启用 + 保存并应用 did not stop the server).
	 * Stage + commit directly, then stop/restart explicitly. */
	handleSaveApply: function(ev, mode) {
		/* Apply the enable toggle FIRST, server-side, reading the
		 * checkbox straight from the DOM: if any other field on
		 * this large form fails validation, the whole-map save
		 * aborts and enabled would silently stay 1 (reported on
		 * real hardware with r26-fix). set-enabled writes UCI,
		 * commits and stops/restarts in one ctl call. */
		var cb = document.querySelector('[data-name="enabled"] input[type="checkbox"]') ||
			document.querySelector('input[type="checkbox"][id$=".enabled"]');
		var want = cb ? (cb.checked ? '1' : '0') : null;
		var self = this;
		var applyEnabled = function() {
			if (want == null)
				return Promise.resolve('');
			return ctl(['set-enabled', want]).then(function(out) {
				if ((out || '').indexOf('enabled=' + want) < 0)
					throw new Error(_('启用状态应用失败：') + (out || '无输出'));
				return out;
			});
		};
		return applyEnabled().then(function() {
			return self.handleSave(ev);
		}).then(function() {
			return callUciCommit('yamabiko');
		}).then(function() {
			/* Map save may have rewritten enabled; re-assert. */
			return applyEnabled();
		}).then(function() {
			notify(want === '0' ? _('已保存，服务已停止') : _('已保存并应用'));
			setTimeout(function() { window.location.reload(); }, 1500);
		}).catch(function(e) {
			ui.addNotification(null, E('p', _('保存失败（启用状态已单独应用）：') + (e.message || e)), 'error');
			setTimeout(function() { window.location.reload(); }, 2500);
		});
	},

	load: function() {
		return Promise.all([
			ctl(['status-panel']).catch(function() { return ''; }),
			ctl(['mesh']).catch(function() { return ''; }),
			uci.load('yamabiko')
		]);
	},

	render: function(data) {
		var parsed = parseStatusPanel(data[0]);
		var panel = parsed.panel, mesh = null;
		try { mesh = JSON.parse(data[1] || 'null'); } catch (e) {}
		var m, s, o;
		var st = parsed.st;

		m = new form.Map('yamabiko', _('Yamabiko'),
			_('tsubasa VPN 客户端（TCP 流 + 国内直连 + 局域网网关）。服务端需开 -streams -gateway -fec。（r39）'));

		s = m.section(form.TypedSection, 'yamabiko', _('状态'));
		s.anonymous = true;


		/* r26 layout: compact, mobile-first. Scoped to this view's
		 * own classes / data-name hooks; colours inherit from the
		 * theme (Argon light/dark) except status accents. */
		o = s.option(form.DummyValue, '_layout_css', '');
		o.rawhtml = true;
		o.cfgvalue = function() {
			return '<style>' + [
				'[data-name="_layout_css"]{display:none!important}',
				'.cbi-map .cbi-section{margin-bottom:14px}',
				'.cbi-map .cbi-section-descr,.cbi-map .cbi-value-description{font-size:12px;opacity:.75;line-height:1.5;overflow-wrap:anywhere}',
				'.cbi-map .btn,.cbi-map button{min-height:38px}',
				'.cbi-map input[type="text"],.cbi-map input[type="password"],.cbi-map select{min-height:36px;max-width:100%;box-sizing:border-box}',
				'.cbi-map .cbi-value-field>input[type="text"],.cbi-map .cbi-value-field>input[type="password"],.cbi-map .cbi-value-field>select,.cbi-map .cbi-value-field>textarea{width:100%}',
				'.cbi-map textarea{max-width:100%;box-sizing:border-box}',
				'.cbi-map .cbi-tabmenu{display:flex;flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none}',
				'.cbi-map .cbi-tabmenu>li{flex:0 0 auto}',
				'.cbi-map .cbi-tabmenu>li>a{white-space:nowrap;padding:10px 14px;display:block}',
				'.cbi-map .cbi-section-table{width:100%}',
				'.cbi-map .cbi-section-table th,.cbi-map .cbi-section-table td{padding:6px 4px;overflow-wrap:anywhere;word-break:break-word;vertical-align:middle}',
				'@media (max-width:640px){.cbi-map .cbi-section-table{font-size:13px}.cbi-map .cbi-section-table th,.cbi-map .cbi-section-table td{padding:5px 3px}}',
				'.cbi-map pre,.modal pre{white-space:pre-wrap;overflow-wrap:anywhere;max-width:100%}',
				'[data-name="_status"] .cbi-value-title,[data-name="_mesh_status"] .cbi-value-title{display:none!important}',
				'[data-name="_status"] .cbi-value-field,[data-name="_mesh_status"] .cbi-value-field{width:100%!important;margin:0!important;float:none!important}',
				'.yb-status-main{font-size:16px;line-height:1.5;overflow-wrap:anywhere}',
				'.yb-items{display:flex;flex-wrap:wrap;gap:3px 14px;margin-top:4px;line-height:1.5}',
				'.yb-muted{opacity:.72;font-size:12px;margin-top:4px;line-height:1.5;overflow-wrap:anywhere}',
				'.yb-warn{margin-top:6px;padding:6px 8px;border:1px solid rgba(224,138,0,.6);border-radius:6px;line-height:1.5;overflow-wrap:anywhere}',
				'.yb-ok{color:#2f9e44}.yb-bad{color:#e03131}.yb-warn-text{color:#e08a00}',
				'.yb-btnrow{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0;align-items:center}',
				'.yb-btnrow .btn{flex:0 1 auto;margin:0!important}',
				'.yb-btnrow input[type="text"]{flex:1 1 160px;min-width:140px}',
				'.yb-btnrow>.cbi-value{display:inline-flex!important;width:auto!important;flex:0 1 auto;margin:0!important;padding:0!important;align-items:center}',
				'.yb-btnrow>.cbi-value .cbi-value-title{display:none!important}',
				'.yb-btnrow>.cbi-value .cbi-value-field{width:auto!important;margin:0!important;float:none!important}',
				'[data-name="_lanes"],[data-name="_socks_keys"]{flex-direction:column!important;align-items:stretch!important}',
				'[data-name="_lanes"] .cbi-value-title,[data-name="_socks_keys"] .cbi-value-title{width:100%!important;text-align:left!important;font-weight:bold;padding:4px 0!important}',
				'[data-name="_lanes"] .cbi-value-field,[data-name="_socks_keys"] .cbi-value-field{width:100%!important;margin:0!important;float:none!important}'
			].join('\n') + '</style>';
		};

		o = s.option(form.DummyValue, '_status', '');
		var statusOption = o;
		o.rawhtml = true;
		o.cfgvalue = function() {
			var running = st.running === '1';
			var socks = st.mode_cfg === 'socks';
			var modeText = socks ? 'SOCKS'
				: (running && st.mode
					? (st.mode === 'streams' ? 'TCP 流' : '逐包（服务端未开 -streams）')
					: 'TUN');
			/* Line 1: state / current server / mode at a glance. */
			var html = '<div class="yb-status-main">' +
				(running
					? '<span class="yb-ok"><strong>● 运行中</strong></span>'
					: '<span class="yb-bad"><strong>● 未运行</strong></span>') +
				(st.server ? ' · 当前 ' + esc(st.server) : '') +
				' · ' + modeText +
				(running && st.uptime_s
					? ' <span class="yb-muted">已运行 ' + humanUptime(st.uptime_s) + '</span>' : '') +
				'</div>';
			/* Line 2: key items, wrapping flex row. */
			var items = [];
			if (socks)
				items.push('监听 ' + esc(st.socks_listen || '127.0.0.1:1080'));
			else
				items.push('TUN ' + esc(st.tun || 'yama0') +
					(st.tun_up === '1' ? ' 已启动' : ' 未启动'));
			if (panel && panel.stats && panel.stats.rtt_ms)
				items.push('延迟 ' + Math.round(panel.stats.rtt_ms) + ' ms · 丢包 ' +
					Number(panel.stats.loss_pct || 0).toFixed(2) + '%' +
					(panel.stats.btlbw_mbps
						? ' · 带宽 ' + Number(panel.stats.btlbw_mbps).toFixed(1) + ' Mbit/s' : ''));
			if (st.today_rx !== undefined)
				items.push('今日 ↓' + humanBytes(st.today_rx) + ' ↑' + humanBytes(st.today_tx));
			if (st.server_rx !== undefined)
				items.push('累计 ↓' + humanBytes(st.server_rx) + ' ↑' + humanBytes(st.server_tx));
			if (st.ipv6_mode === 'block' && st.ipv6_blocked === '1')
				items.push('<span class="yb-ok"><strong>IPv6 拦截中</strong></span>');
			html += '<div class="yb-items">' +
				items.map(function(x) { return '<span>' + x + '</span>'; }).join('') + '</div>';
			/* Line 3 (muted small): short version + path summary. */
			var muted = ['版本 ' + esc(String(st.version || '未安装').split(' (')[0])];
			if (socks)
				muted.push('单出口，无 TUN/故障转移/Lanes/局域网网关');
			if (panel && Array.isArray(panel.paths) && panel.paths.length) {
				var rtts = panel.paths.map(function(pth) { return pth.rtt_ms; })
					.filter(function(v) { return v > 0; });
				muted.push('路径 ' + panel.paths.length + ' 条' +
					(rtts.length
						? ' · ' + Math.round(Math.min.apply(null, rtts)) +
							'–' + Math.round(Math.max.apply(null, rtts)) + ' ms'
						: ''));
			}
			if (st.ipv6_mode === 'block' && st.ipv6_blocked === '1')
				muted.push('旁路由仍需主路由关 RA/DHCPv6');
			html += '<div class="yb-muted">' + muted.join(' · ') + '</div>';
			/* Warnings only when something is wrong. */
			var warns = [];
			if (!running) {
				if (st.enabled !== '1')
					warns.push('先打开下方「启用」。');
				else if (st.core_installed === '0')
					warns.push('核心未安装，装 yamabiko 核心包后会自动启动。');
				else if (st.start_error)
					warns.push('已启用但启动失败：' + esc(st.start_error));
				else
					warns.push('已启用但未运行，点「重启服务」；装包/升级后会自动启动。');
			}
			var activeExit = (panel && panel.active) || st.core_active || '';
			if (activeExit && st.server && activeExit !== st.server && activeExit !== 'main')
				warns.push('实际出口：' + esc(activeExit) + '（与所选不同，故障转移中）');
			if (panel && panel.waiting && panel.waiting.name && panel.waiting.problem)
				warns.push('等「' + esc(panel.waiting.name) + '」应答：' + esc(maskText(panel.waiting.problem)));
			if (st.ipv6_mode === 'block' && st.enabled === '1' && !running)
				warns.push('<strong>IPv6 拦截待生效</strong>：服务恢复后自动拦截，先看日志。');
			else if (st.ipv6_mode === 'block' && st.enabled === '1' && st.ipv6_blocked !== '1')
				warns.push('<strong>IPv6 拦截失败</strong>：规则没下发，查 iptables/ip6tables，点「一键诊断」。');
			else if (st.ipv6_mode !== 'off' && st.ipv6_mode !== 'block' && st.ipv6_leak === '1')
				warns.push('<strong>IPv6 可能泄漏</strong>：点「一键拦截 IPv6」，或主路由关 RA/DHCPv6。');
			if (st.iptables === '0') {
				var installCmd = (st.pkgmgr === 'apk')
					? 'apk update &amp;&amp; apk add iptables-nft'
					: 'opkg update &amp;&amp; opkg install iptables-nft';
				warns.push('<strong>缺 iptables</strong>，转发规则下发不了。SSH 执行 <code>' +
					installCmd + '</code> 后重启服务。');
			}
			warns.forEach(function(w) { html += '<div class="yb-warn">' + w + '</div>'; });
			return html;
		};

		o = s.option(form.Button, '_restart', '');
		o.inputtitle = _('重启服务');
		o.inputstyle = 'apply';
		o.onclick = function() {
			return ctl(['restart']).then(function() {
				notify(_('Yamabiko 已重启，状态会自动刷新。'));
			});
		};

		o = s.option(form.Button, '_diag', '');
		o.inputtitle = _('一键诊断');
		o.onclick = function() {
			return ctl(['diag']).then(function(out) {
				ui.showModal(_('Yamabiko 自检'), [
					E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' }, out || _('无输出')),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_log', '');
		o.inputtitle = _('查看日志');
		o.onclick = function() {
			var showLog = function() {
				return ctl(['log']).then(function(out) {
					ui.showModal(_('Yamabiko 日志'), [
						E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' },
							out || _('暂无日志')),
						E('div', { 'class': 'right' }, [
							E('button', {
								'class': 'btn cbi-button',
								'click': showLog
							}, _('刷新')),
							' ',
							E('button', {
								'class': 'btn cbi-button',
								'click': ui.hideModal
							}, _('关闭'))
						])
					]);
				});
			};
			return showLog();
		};

		o = s.option(form.Button, '_connections', '');
		o.inputtitle = _('连接');
		o.onclick = function() {
			return ctl(['connections']).then(function(out) {
				var text = out;
				try {
					var list = JSON.parse(out || '[]');
					if (!Array.isArray(list)) list = list.connections || [];
					text = list.length ? ('共 ' + list.length + ' 条连接' +
						(list.length > 50 ? '，只显示前 50 条' : '') + '（地址已掩码）\n' +
						list.slice(0, 50).map(function(c, i) {
							return (i + 1) + '. ' + (c.proto || '') + ' ' +
								maskText(c.local || '') + ' -> ' + maskText(c.remote || '') +
								(c.app ? '  ' + maskText(c.app) : '') +
								(c.bytes_down || c.bytes_up
									? '  ↓' + humanBytes(c.bytes_down) + ' ↑' + humanBytes(c.bytes_up) : '');
						}).join('\n')) : _('暂无连接');
				} catch (e) { text = maskText(text); }
				ui.showModal(_('当前连接'), [
					E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' }, text || _('服务未运行')),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_flows', '');
		o.inputtitle = _('流量明细');
		o.onclick = function() {
			return ctl(['flows']).then(function(out) {
				var text = out;
				try {
					var d = JSON.parse(out || '{}');
					text = formatPanel(d.flows || [], _('暂无流记录'));
				} catch (e) { text = maskText(text); }
				ui.showModal(_('流量明细'), [
					E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' }, (text || _('服务未运行')).substring(0, 30000)),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_names', '');
		o.inputtitle = _('域名记录');
		o.onclick = function() {
			return ctl(['names']).then(function(out) {
				var text = out;
				try {
					var d = JSON.parse(out || '{}');
					if (d.enabled === false) text = _('域名记录未启用（SOCKS 模式下核心不做 names，或服务未运行）。');
					else {
						var list = d.recent || d.records || d.names || [];
						text = formatPanel(list, _('暂无域名记录'));
					}
				} catch (e) { text = maskText(text); }
				ui.showModal(_('域名分流记录'), [
					E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' }, (text || _('服务未运行')).substring(0, 30000)),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_routetry', '');
		o.inputtitle = _('分流试算');
		o.onclick = function() {
			var input = E('input', { 'type': 'text', 'placeholder': 'example.com', 'style': 'width:100%' });
			ui.showModal(_('分流试算'), [
				E('p', _('域名：')), input,
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-positive',
						'click': function() {
							return ctl(['route-try', input.value.trim()]).then(function(out) {
								ui.showModal(_('分流试算结果'), [
									E('pre', { 'style': 'white-space:pre-wrap' }, maskText(out || _('无结果'))),
									closeButton()
								]);
							});
						}
					}, _('试算')),
					' ',
					E('button', { 'class': 'btn cbi-button', 'click': ui.hideModal }, _('取消'))
				])
			]);
		};

		o = s.option(form.Button, '_stats_history', '');
		o.inputtitle = _('流量历史');
		o.onclick = function() {
			var container = E('div', { 'style': 'max-height:60vh;overflow:auto' }, _('加载中……'));
			var renderDays = function(days) {
				return ctl(['stats-history', String(days)]).then(function(out) {
					var rows = [];
					(out || '').split('\n').forEach(function(line) {
						var parts = line.split('\t');
						if (parts.length === 3)
							rows.push({ date: parts[0], rx: parseInt(parts[1], 10) || 0, tx: parseInt(parts[2], 10) || 0 });
					});
					var max = 1;
					rows.forEach(function(r) { max = Math.max(max, r.rx + r.tx); });
					container.innerHTML = '';
					if (!rows.length) {
						container.appendChild(E('p', _('暂无统计（服务运行并产生流量后开始记录）')));
						return;
					}
					rows.forEach(function(r) {
						container.appendChild(E('div', {
							'style': 'display:flex;align-items:center;gap:8px;margin:2px 0;font-size:12px',
							'title': r.date + ' ↓' + humanBytes(r.rx) + ' ↑' + humanBytes(r.tx)
						}, [
							E('span', { 'style': 'width:44px;text-align:right;flex:none' }, r.date.substring(5)),
							E('span', { 'style': 'flex:1;background:rgba(128,128,128,.25);height:12px;border-radius:2px;overflow:hidden;display:flex' }, [
								E('span', { 'style': 'display:block;height:100%;background:#4a90d9;width:' + Math.round(r.rx / max * 100) + '%' }),
								E('span', { 'style': 'display:block;height:100%;background:#e08a3c;width:' + Math.round(r.tx / max * 100) + '%' })
							]),
							E('span', { 'style': 'white-space:nowrap' }, '↓' + humanBytes(r.rx) + ' ↑' + humanBytes(r.tx))
						]));
					});
					container.appendChild(E('p', { 'style': 'font-size:12px' },
						_('蓝=下载，橙=上传；条长按当日总量相对最大值。')));
				});
			};
			ui.showModal(_('流量历史'), [
				E('div', { 'class': 'right' }, [
					E('button', { 'class': 'btn cbi-button', 'click': function() { return renderDays(7); } }, _('近 7 天')),
					' ',
					E('button', { 'class': 'btn cbi-button', 'click': function() { return renderDays(30); } }, _('近 30 天'))
				]),
				container,
				closeButton()
			]);
			return renderDays(30);
		};

		o = s.option(form.Button, '_ipv6block', '');
		o.inputtitle = _('一键拦截 IPv6');
		o.onclick = function() {
			ui.showModal(_('一键拦截 IPv6 泄漏'), [
				E('p', _('将设置 IPv6 防泄漏为「拦截」并重启 Yamabiko 服务。局域网设备的 IPv6 上网会被拒绝并回落 IPv4；路由器自身（包括连服务器）不受影响。')),
				E('p', _('注意：旁路由且 IPv6 网关是主路由时，设备 IPv6 不经过本机，拦截无效，还需在主路由关 RA/DHCPv6（一键诊断里有命令）。')),
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-positive',
						'click': function() {
							return ctl(['ipv6-block']).then(function(out) {
								ui.hideModal();
								notify(out || _('已开启拦截'));
								setTimeout(function() { window.location.reload(); }, 1500);
							});
						}
					}, _('确认拦截')),
					' ',
					E('button', {
						'class': 'btn cbi-button',
						'click': ui.hideModal
					}, _('取消'))
				])
			]);
		};

		s = m.section(form.GridSection, 'server', _('服务器列表'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.description = _('地址/密码已掩码，点编辑看真实值；编辑里可覆盖传输/混淆/伪装、导出链接。');

		o = s.option(form.Value, 'name', _('名称'));
		o.width = '38%';
		o.placeholder = _('如：东京 VPS');
		o.rmempty = false;
		o.description = _('不能重复（中文/空格/-/_ 可以；不能含 \'、|、=）。改名后重新选择当前服务器。');
		o.validate = function(section_id, value) {
			value = (value || '').trim();
			if (!value) return _('名称不能为空');
			if (/['|=\n\r\t]/.test(value)) return _('名称不能包含 \'、|、= 或换行（中文、空格、-、_ 可以）');
			var dup = uci.sections('yamabiko', 'server').some(function(sec) {
				return sec['.name'] !== section_id && (sec.name || '').trim() === value;
			});
			return dup ? _('已有同名服务器，名称不能重复') : true;
		};

		o = s.option(form.Value, 'address', _('地址'));
		o.width = '42%';
		o.placeholder = 'vps.example.com:15300';
		o.rmempty = false;
		o.validate = function(section_id, value) {
			value = (value || '').trim();
			if (/\s/.test(value)) return _('地址不能包含空格');
			var m = value.match(/^(\[[0-9a-fA-F:]+\]|[^:\/]+):([0-9]{1,5})$/);
			if (!m) return _('格式应为 域名或IP:端口，如 vps.example.com:15300');
			var port = parseInt(m[2], 10);
			return (port >= 1 && port <= 65535) ? true : _('端口应在 1-65535 之间');
		};
		/* Table preview only; modal edit/save use cfgvalue/formvalue. */
		o.textvalue = function(section_id) {
			return maskAddress(this.cfgvalue(section_id));
		};

		o = s.option(form.Value, 'password', _('密码'));
		o.password = true;
		o.rmempty = false;
		o.textvalue = function(section_id) {
			return this.cfgvalue(section_id) ? '••••' : '';
		};
		o.description = _('必填，两端一致；建议长随机字符串。');


		o = s.option(form.DummyValue, 'source', _('来源'));
		o.modalonly = true;
		o.cfgvalue = function(section_id) {
			return uci.get('yamabiko', section_id, 'source') === 'subscription'
				? _('订阅') : _('手动');
		};
		o.description = _('订阅节点更新时同步（下架自动移除）；手动节点不受影响。');

		o = s.option(form.ListValue, 'transport', _('传输（本台）'));
		o.modalonly = true;
		o.value('', _('跟随全局'));
		o.value('udp', 'UDP');
		o.value('auto', _('自动'));
		o.value('faketcp', 'fake-TCP');
		o = s.option(form.ListValue, 'obfs', _('混淆（本台）'));
		o.modalonly = true;
		o.value('', _('跟随全局'));
		o.value('1', _('开'));
		o.value('0', _('关'));
		o = s.option(form.ListValue, 'look', _('伪装（本台）'));
		o.modalonly = true;
		o.value('', _('跟随全局'));
		o.value('quic', 'QUIC / HTTP3');
		o = s.option(form.Value, 'look_name', _('伪装站点名（本台）'));
		o.modalonly = true;
		o.placeholder = _('留空跟随全局');

		o = s.option(form.Button, '_export_link', '');
		o.modalonly = true;
		o.inputtitle = _('导出链接（含密码，勿外发）');
		o.description = _('新添加/刚改名的先保存再导出。');
		o.onclick = function(ev, section_id) {
			var name = uci.get('yamabiko', section_id, 'name');
			if (!name) { notify(_('先保存服务器，再导出链接')); return; }
			return ctl(['export-link', name]).then(function(out) {
				out = (out || '').trim();
				if (out.indexOf('tsubasa://') !== 0) {
					notify(out || _('导出失败'));
					return;
				}
				var area = E('textarea', { 'readonly': 'readonly', 'rows': 3, 'style': 'width:100%' }, out);
				ui.showModal(_('服务器链接（含密码，勿外发）'), [
					area,
					E('p', _('复制到手机/其它客户端导入，不要截图外发。')),
					E('div', { 'class': 'right' }, [
						E('button', {
							'class': 'btn cbi-button cbi-button-positive',
							'click': function() {
								area.select();
								var done = function() { notify(_('已复制')); };
								if (navigator.clipboard && navigator.clipboard.writeText)
									navigator.clipboard.writeText(out).then(done, function() {
										document.execCommand('copy'); done();
									});
								else {
									document.execCommand('copy'); done();
								}
							}
						}, _('复制链接')),
						' ',
						E('button', { 'class': 'btn cbi-button', 'click': ui.hideModal }, _('关闭'))
					])
				]);
			});
		};

		/* Sort/batch/speedtest sit directly under the server list
		 * as one button group (r25 layout); the enable/current
		 * selector row follows, adjacent to the list. */
		/* NamedSection 'main' (r26-fix): 启用/当前服务器 bind to the
		 * main section explicitly, not via a TypedSection match. */
		s = m.section(form.NamedSection, 'main', 'yamabiko', '');
		s.addremove = false;
		o = s.option(form.Button, '_server_sort', '');
		o.inputtitle = _('按名称排序');
		o.onclick = function() {
			return ctl(['server-sort']).then(function(out) {
				notify(out || _('已排序'));
				setTimeout(function() { window.location.reload(); }, 1500);
			});
		};
		o = s.option(form.Button, '_batch_delete', '');
		o.inputtitle = _('批量删除');
		o.inputstyle = 'remove';
		o.onclick = function() {
			var boxes = uci.sections('yamabiko', 'server').filter(function(sec) {
				return sec.name;
			}).map(function(sec) {
				var cb = E('input', { 'type': 'checkbox', 'value': sec.name });
				return { name: sec.name, cb: cb, row: E('label', { 'style': 'display:block;margin:2px 0;padding:7px 0' }, [cb, ' ' + sec.name]) };
			});
			if (!boxes.length) { notify(_('没有可删除的服务器')); return; }
			ui.showModal(_('批量删除服务器'), boxes.map(function(b) { return b.row; }).concat([
				E('p', _('勾选要删除的服务器。删除当前服务器时会自动改用列表第一台；保存并应用后生效。')),
				E('div', { 'class': 'right' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-negative',
						'click': function() {
							var names = boxes.filter(function(b) { return b.cb.checked; })
								.map(function(b) { return b.name; });
							if (!names.length) { notify(_('先勾选要删除的服务器')); return; }
							return ctl(['server-batch-delete'].concat(names)).then(function(out) {
								ui.hideModal();
								notify(out || _('已删除'));
								setTimeout(function() { window.location.reload(); }, 1500);
							});
						}
					}, _('删除所选')),
					' ',
					E('button', { 'class': 'btn cbi-button', 'click': ui.hideModal }, _('取消'))
				])
			]));
		};

		o = s.option(form.Button, '_speedtest', '');
		o.inputtitle = _('测速选最快');
		o.onclick = function() {
			notify(_('正在并行测速……'));
			return ctl(['speedtest']).then(function(out) {
				var rows = [], core = {};
				(out || '').split('\n').forEach(function(line) {
					var m = line.match(/^result=(.*)\t(timeout|[0-9.]+)\t([0-9.]+)$/);
					if (m) { rows.push({ name: m[1], ms: m[2], loss: parseFloat(m[3]) }); return; }
					var kv = line.match(/^(core_rtt|core_loss|core_active)=(.*)$/);
					if (kv) core[kv[1]] = kv[2];
				});
				/* Score: ping ms penalized by loss; the active exit
				 * blends in the core's measured RTT/loss (half/half),
				 * since tunnel RTT is what traffic actually sees. */
				rows.forEach(function(r) {
					if (r.ms === 'timeout') { r.score = Infinity; return; }
					r.score = parseFloat(r.ms) * (1 + r.loss / 100);
					if (core.core_active === r.name && core.core_rtt) {
						var coreScore = parseFloat(core.core_rtt) *
							(1 + parseFloat(core.core_loss || 0) / 100);
						r.coreRtt = core.core_rtt;
						r.coreLoss = core.core_loss || '0';
						r.score = (r.score + coreScore) / 2;
					}
				});
				rows.sort(function(a, b) { return a.score - b.score; });
				var best = rows.filter(function(r) { return r.score !== Infinity; })[0] || null;
				var body = rows.length
					? rows.map(function(r, i) {
						var line = (i + 1) + '. ' + r.name + '：' +
							(r.ms === 'timeout' ? _('超时') : r.ms + ' ms') +
							'，' + _('丢包') + ' ' + r.loss + '%';
						if (r.coreRtt)
							line += '，' + _('核心 RTT') + ' ' + Math.round(parseFloat(r.coreRtt)) +
								' ms / ' + _('丢包') + ' ' + Number(r.coreLoss).toFixed(2) + '%';
						if (r.score !== Infinity)
							line += '（' + _('排序分') + ' ' + r.score.toFixed(1) + '）';
						return line;
					}).join('\n')
					: _('没有可测的服务器');
				var buttons = [];
				if (best) {
					buttons.push(E('button', {
						'class': 'btn cbi-button cbi-button-positive',
						'click': function() {
							return ctl(['switch', best.name]).then(function(res) {
								ui.hideModal();
								notify(res || _('已切换'));
								setTimeout(function() { window.location.reload(); }, 1500);
							});
						}
					}, _('切到最快：') + best.name));
					buttons.push(' ');
				}
				buttons.push(E('button', {
					'class': 'btn cbi-button',
					'click': ui.hideModal
				}, _('关闭')));
				ui.showModal(_('服务器测速'), [
					E('pre', body),
					E('div', { 'class': 'right' }, buttons)
				]);
			});
		};

		/* Enable + current-server selector row, adjacent to the
		 * server list above (r25 layout). TypedSection over the
		 * singleton 'main' yamabiko section: same UCI fields as
		 * before (enabled/current), only the placement changed. */
		/* enabled/current live in the NamedSection 'main' above
		 * (same section as the sort/batch/speedtest buttons):
		 * a separate TypedSection matching 'main' made the Flag
		 * write unreliable. */
		o = s.option(form.Flag, 'enabled', _('启用'));
		o.enabled = '1';
		o.disabled = '0';
		o.default = '0';
		o.rmempty = false;
		o.description = _('勾选/取消立即生效（启动/停止服务），不用等保存。');
		/* r30: apply the toggle IMMEDIATELY on change, server-side.
		 * Save&apply alone proved unreliable on real hardware
		 * (r26..r29: unchecking + 保存并应用 left enabled=1 and
		 * the service running, while yamabiko-ctl set-enabled 0
		 * in a shell worked) -- whether the whole-map save aborted
		 * on some field or the browser ran a cached view JS, the
		 * stop must not depend on the form save. set-enabled
		 * writes UCI + commits + stops/restarts in one ctl call;
		 * the later save&apply re-asserts the same value. */
		o.onchange = function(ev, section_id, value) {
			var want = (value === true || value === 1 || value === '1') ? '1' : '0';
			return ctl(['set-enabled', want]).then(function(out) {
				if ((out || '').indexOf('enabled=' + want) < 0)
					throw new Error(out || '无输出');
				notify(want === '1' ? _('服务已启动') : _('服务已停止'));
			}).catch(function(e) {
				ui.addNotification(null, E('p',
					_('启用状态应用失败：') + (e.message || e)), 'error');
			});
		};

		var servers = uci.sections('yamabiko', 'server');
		o = s.option(form.ListValue, 'current', _('当前服务器'));
		if (servers.length) {
			servers.forEach(function(sec) {
				/* Store the server NAME, not the section id: anonymous
				 * @server[N] indexes / cfg ids are not stable across
				 * GridSection saves, so an id-based current silently
				 * fell back to the first server. Name only also keeps
				 * address/port out of the selector. */
				if (sec.name)
					o.value(sec.name, sec.name);
			});
			o.default = servers[0].name || '';
			o.description = _('保存并应用后生效。');
		} else {
			o.value('', _('（暂无服务器）'));
			o.default = '';
			o.description = _('先在上方列表添加一台服务器。');
		}
		o.rmempty = false;

		s = m.section(form.NamedSection, 'main', 'yamabiko', _('设置'));
		var settingsSection = s;
		s.addremove = false;
		/* Native LuCI tabs inside the settings section; saving is
		 * unchanged (one map, one save). Server list sits above. */
		s.tab('basic', _('基本'));
		s.tab('socks', _('SOCKS'));
		s.tab('route', _('分流 / DNS'));
		s.tab('machines', _('Machines'));
		s.tab('advanced', _('高级'));

		o = s.taboption('basic', form.ListValue, 'mode', _('运行模式'));
		o.value('tun', _('TUN 全局（网关 + 故障转移）'));
		o.value('socks', _('SOCKS/HTTP 代理（单出口，无 TUN）'));
		o.default = 'tun';
		o.description = _('SOCKS 单出口，无故障转移/Lanes/Machines/网关；与 TUN 互斥。切换后保存并应用生效。');

		o = s.taboption('basic', form.ListValue, 'domestic', _('国内直连'));
		o.value('cn', _('中国大陆地址直连'));
		o.value('none', _('不分流，全部走隧道'));
		o.default = 'cn';

		o = s.taboption('basic', form.Flag, 'lan_gateway', _('局域网设备走隧道'));
		o.default = '1';
		o.description = _('关掉则只有路由器本身走隧道。');

		o = s.taboption('basic', form.Flag, 'route_auto', _('自动设置路由'));
		o.default = '1';
		o.depends('mode', 'tun');
		o.description = _('默认开。关掉则核心只建 TUN，不设路由/DNS/防火墙规则，需自己设路由（上游 [route] auto = false）；局域网网关同时失效。');

		o = s.taboption('basic', form.ListValue, 'ipv6_mode', _('IPv6 防泄漏'));
		o.value('warn', _('只警告（默认）'));
		o.value('block', _('拦截：拒绝局域网 IPv6 转发绕过'));
		o.value('off', _('关闭检查'));
		o.default = 'warn';
		o.description = _('拦截=拒绝经本机转发的局域网 IPv6（回落 IPv4，停服自动清理）；旁路由仍需主路由关 RA/DHCPv6。');

		o = s.taboption('basic', form.Flag, 'watchdog', _('看门狗自动重启'));
		o.default = '1';
		o.description = _('异常时自动重启（带退避，原因记入日志）。');

		o = s.taboption('basic', form.ListValue, 'transport', _('传输方式'));
		o.value('udp', 'UDP');
		o.value('auto', _('自动（UDP 不通时试 fake-TCP）'));
		o.value('faketcp', 'fake-TCP');
		o.default = 'udp';

		o = s.taboption('basic', form.Flag, 'fec', _('前向纠错 (FEC)'));
		o.default = '1';
		o.description = _('两端都要开，抗丢包核心，代价是多用带宽。');

		o = s.taboption('basic', form.Flag, 'obfs', _('混淆 (obfs)'));
		o.default = '1';

		o = s.taboption('basic', form.ListValue, 'look', _('外观伪装'));
		o.value('', _('不用（按 obfs 设置）'));
		o.value('quic', 'QUIC / HTTP3');

		o = s.taboption('basic', form.Value, 'look_name', _('伪装站点名'));
		o.placeholder = 'www.example.org';
		o.description = _('支持 HTTP/3 的站点名，服务端最好监听 443。');
		o.depends('look', 'quic');

		o = s.taboption('basic', form.Value, 'paths', _('并行路由数'));
		o.datatype = 'range(1,64)';
		o.default = '4';
		o.description = _('丢包线路上 4~8 较合适。');

		o = s.taboption('basic', form.Value, 'tun_addr', _('隧道地址'));
		o.default = '10.9.0.2/24';
		o.validate = function(section_id, value) {
			return /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(value || '')
				? true : _('格式应为 IPv4/前缀，如 10.9.0.2/24');
		};
		o.description = _('每台客户端不同，服务端常用 10.9.0.1/24。');

		o = s.taboption('socks', form.DummyValue, '_socks_note', '');
		o.cfgvalue = function() { return _('仅 SOCKS 模式生效（基本标签切换）；设备密钥在本标签下方。'); };
		o = s.taboption('socks', form.Value, 'socks_listen', _('SOCKS 监听'));
		o.default = '127.0.0.1:1080';
		o.placeholder = '127.0.0.1:1080';
		o.depends('mode', 'socks');
		o.validate = function(section_id, value) {
			var m = (value || '').match(/^(?:([0-9]{1,3}(?:\.[0-9]{1,3}){3})|\[([0-9a-fA-F:]+)\]):([0-9]{1,5})$/);
			if (!m || (m[1] && !isIPv4(m[1])))
				return _('格式应为 IP:端口，如 127.0.0.1:1080；局域网用 0.0.0.0:1080 并配密钥/允许网段');
			var port = parseInt(m[3], 10);
			return (port >= 1 && port <= 65535) ? true : _('端口应在 1-65535 之间');
		};
		o.description = _('127.0.0.1 仅本机；0.0.0.0 给局域网用，须配密钥或允许网段，否则拒绝启动（防开放代理）。');

		o = s.taboption('socks', form.DynamicList, 'socks_allow', _('SOCKS 允许网段'));
		o.placeholder = '192.168.1.0/24';
		o.validate = listValidator(function(v) { return isIpCidr(v, false); },
			_('允许网段应为 IP 或 CIDR'));
		o.depends('mode', 'socks');
		o.description = _('只有这些网段能连代理，留空按核心默认。');

		o = s.taboption('socks', form.DynamicList, 'socks_no_key', _('SOCKS 免密钥网段'));
		o.placeholder = '192.168.1.0/24';
		o.validate = listValidator(function(v) { return isIpCidr(v, false); },
			_('免密钥网段应为 IP 或 CIDR'));
		o.depends('mode', 'socks');
		o.description = _('这些网段不用密钥，其余需设备密钥当代理密码。');

		o = s.taboption('route', form.DynamicList, 'dns', _('隧道 DNS'));
		o.placeholder = '1.1.1.1';
		o.validate = listValidator(function(v) {
			return isIPv4(v);
		}, _('隧道 DNS 应为 IPv4 地址（DoH 请填国内/探测 DNS）'));
		o.description = _('一行一个，留空用 1.1.1.1 / 8.8.8.8。');

		o = s.taboption('route', form.DynamicList, 'names_domestic', _('国内 DNS'));
		o.placeholder = '223.5.5.5';
		o.validate = listValidator(function(v) {
			return isDnsEntry(v);
		}, _('国内 DNS 应为 IPv4 地址，或 https://IP/dns-query 形式的 DoH（主机不能填域名/IPv6）'));
		o.description = _('一行一个，支持 DoH（主机填 IP，如 https://223.5.5.5/dns-query），留空用核心默认。');

		o = s.taboption('route', form.DynamicList, 'names_probe', _('探测 DNS'));
		o.placeholder = '8.8.8.8';
		o.validate = listValidator(function(v) {
			return isDnsEntry(v);
		}, _('探测 DNS 应为 IPv4 地址，或 https://IP/dns-query 形式的 DoH（主机不能填域名/IPv6）'));
		o.description = _('一行一个，支持 DoH（主机填 IP，如 https://8.8.8.8/dns-query），留空用核心默认。');

		o = s.taboption('route', form.ListValue, 'ads_level', _('广告拦截'));
		o.value('off', _('关闭'));
		o.value('standard', _('标准'));
		o.value('ultra', _('强力'));
		o.default = 'off';
		o.description = _('核心内置拦截，保存并应用后生效；关闭且未填下方列表时不启用。');

		o = s.taboption('route', form.DynamicList, 'ads_lists', _('自定义拦截列表'));
		o.placeholder = 'https://example.com/ads.txt';
		o.validate = listValidator(function(v) {
			return !/[\s"']/.test(v);
		}, _('拦截列表不能含空格或引号'));
		o.description = _('一行一个列表 URL 或路由器上的文件路径，留空用核心内置。');

		o = s.taboption('route', form.DynamicList, 'ads_allow', _('广告放行域名'));
		o.placeholder = 'example.com';
		o.validate = listValidator(function(v) {
			return !/[\s"']/.test(v);
		}, _('放行域名不能含空格或引号'));
		o.description = _('一行一个域名，这些域名不拦截（误杀时填这里）。');

		o = s.taboption('route', form.DynamicList, 'rules', _('分流规则表'));
		o.placeholder = 'suffix,example.com,direct';
		o.validate = function(section_id, value) {
			if (!value) return true;
			var m = value.match(/^(suffix|domain|keyword|list|geosite|cidr|country|port|tcp|udp|device),([^,]+),(.+)$/);
			if (!m) return _('格式：类型,对象,去向。类型 suffix/domain/keyword/list/geosite/cidr/country/port/tcp/udp/device（程序类 app/tree/lua 路由器不支持）；去向 direct/proxy/block/ask 或 Lanes/服务器名');
			if (/\s/.test(value)) return _('规则不能包含空格');
			if (m[3] === 'ask' && ['device', 'port', 'tcp', 'udp'].indexOf(m[1]) === -1)
				return _('ask 只适用于 device/port/tcp/udp 类规则');
			return true;
		};
		o.description = _('一行一条 类型,对象,去向（除程序类）。去向 direct/proxy/block/ask 或 Lanes/服务器名。如 suffix,baidu.com,direct、geosite,netflix,proxy。');


		/* Link / subscription import lives ONLY in the advanced tab
		 * (r23: it used to be a standalone section below Settings, so
		 * it showed under every tab and looked duplicated). Text goes
		 * to a /tmp file and yamabiko-ctl parses it; results are
		 * counts only, addresses and passwords are never echoed back,
		 * and the fields are never written to UCI. */
		o = s.taboption('advanced', form.TextValue, '_import_links', _('tsubasa:// 链接（可多行）'));
		o.rows = 3;
		o.write = function() {};
		o.description = _('粘贴多行链接导入：校验、去重、重名加后缀。导入后选当前服务器并保存应用。');
		o = s.taboption('advanced', form.Button, '_do_import_links', '');
		o.inputtitle = _('导入链接');
		o.inputstyle = 'apply';
		o.onclick = function() {
			var el = document.querySelector('[data-name="_import_links"] textarea, [id$="-_import_links"] textarea');
			var text = el ? el.value : '';
			if (!text.trim()) { notify(_('先粘贴 tsubasa:// 链接')); return; }
			return fs.write('/tmp/yamabiko-links.txt', text).then(function() {
				return ctl(['import-links']);
			}).then(function(out) {
				ui.showModal(_('导入链接'), [
					E('pre', { 'style': 'white-space:pre-wrap' }, out || _('完成')),
					closeButton()
				]);
				setTimeout(function() { window.location.reload(); }, 2500);
			}).catch(function(e) { notify(_('导入失败：') + e); });
		};
		o = s.taboption('advanced', form.DummyValue, '_sub_saved', _('已保存订阅'));
		o.cfgvalue = function() {
			if (st.subscription_saved !== '1')
				return _('还没有保存的订阅地址');
			/* Masked host + time only: the stored URL may carry a
			 * token and is never echoed back to the page. */
			return (st.subscription_host || '***') +
				(st.subscription_updated ? '，上次更新 ' + st.subscription_updated : '') +
				_('。留空点按钮用已存地址更新（不回显）；已下架订阅节点自动移除，手动节点不受影响。');
		};
		o = s.taboption('advanced', form.Value, '_sub_url', _('订阅地址'));
		o.placeholder = 'https://example.com/sub';
		o.write = function() {};
		o.description = _('明文或 base64 订阅，校验去重；只在点按钮时更新，不自动刷新。');
		var subUrlOption = o;

		o = s.taboption('advanced', form.Button, '_do_import_sub', '');
		o.inputtitle = _('拉取 / 更新订阅');
		o.inputstyle = 'apply';
		o.onclick = function() {
			var el = document.querySelector('[data-name="_sub_url"] input, [id$="-_sub_url"] input');
			var url = el ? el.value.trim() : '';
			if (!url) {
				/* Empty field: refresh the stored subscription. */
				return ctl(['import-sub-saved']).then(function(out) {
					ui.showModal(_('更新订阅'), [
						E('pre', { 'style': 'white-space:pre-wrap' }, out || _('完成')),
						closeButton()
					]);
					setTimeout(function() { window.location.reload(); }, 2500);
				});
			}
			notify(_('正在拉取订阅……'));
			return ctl(['import-sub', url]).then(function(out) {
				ui.showModal(_('拉取订阅'), [
					E('pre', { 'style': 'white-space:pre-wrap' }, out || _('完成')),
					closeButton()
				]);
				setTimeout(function() { window.location.reload(); }, 2500);
			});
		};

		o = s.taboption('advanced', form.Button, '_export', '');
		o.inputtitle = _('导出备份');
		o.onclick = function() {
			return ctl(['export']).then(function(out) {
				var blob = new Blob([out], { type: 'text/plain' });
				var a = document.createElement('a');
				a.href = URL.createObjectURL(blob);
				a.download = 'yamabiko-backup.conf';
				a.click();
				URL.revokeObjectURL(a.href);
				notify(_('已导出。文件含密码，请妥善保管。'));
			});
		};

		o = s.taboption('advanced', form.Button, '_import', '');
		o.inputtitle = _('导入备份');
		o.onclick = function() {
			var input = E('input', { 'type': 'file', 'accept': '.conf,.txt' });
			input.addEventListener('change', function() {
				var file = input.files && input.files[0];
				if (!file) return;
				file.text().then(function(text) {
					return fs.write('/tmp/yamabiko-import.conf', text);
				}).then(function() {
					return ctl(['import']);
				}).then(function(out) {
					notify(out || _('导入完成'));
					setTimeout(function() { window.location.reload(); }, 1500);
				}).catch(function(e) {
					notify(_('导入失败：') + e);
				});
			});
			input.click();
		};

		o = s.taboption('advanced', form.Flag, 'verbose', _('详细日志'));
		o.default = '0';

		/* Machines (mesh): state from core /mesh; create/leave via
		 * control socket; join via invitation text (core -join). */
		s = settingsSection;
		o = s.taboption('machines', form.DummyValue, '_mesh_status', '');
		var meshOption = o;
		o.rawhtml = true;
		o.cfgvalue = function() {
			if (!mesh) return esc(_('核心未运行或无状态（需 TUN 模式并启用；SOCKS 不支持）。'));
			var html = 'state：' + esc(mesh.state || 'none');
			var extra = Object.keys(mesh).filter(function(k) {
				return ['state', 'since', 'at_ms'].indexOf(k) === -1;
			}).map(function(k) {
				var v = maskDeep(mesh[k]);
				return esc(k) + '：' + esc(typeof v === 'object' ? JSON.stringify(v, null, 2) : v);
			});
			if (extra.length) html += '<br/>' + extra.join('<br/>');
			if ((mesh.state || 'none') === 'none')
				html += '<br/>' + esc(_('还没加入：点「创建网络」，或粘贴邀请「加入网络」。'));
			return html;
		};
		o = s.taboption('machines', form.TextValue, '_mesh_invite', _('加入邀请'));
		o.write = function() {};
		o.rows = 3;
		o.description = _('粘贴其它机器的邀请（不回显）。');
		o = s.taboption('machines', form.Button, '_mesh_new', '');
		o.inputtitle = _('创建网络');
		o.onclick = function() {
			return ctl(['mesh-new']).then(function(out) {
				ui.showModal(_('Machines'), [E('pre', { 'style': 'white-space:pre-wrap' }, out || _('完成')), closeButton()]);
			});
		};

		o = s.taboption('machines', form.Button, '_mesh_join', '');
		o.inputtitle = _('加入网络');
		o.inputstyle = 'apply';
		o.onclick = function() {
			var el = document.querySelector('[data-name="_mesh_invite"] textarea, [id$="-_mesh_invite"] textarea');
			var text = el ? el.value : '';
			if (!text.trim()) { notify(_('先粘贴邀请')); return; }
			return fs.write('/tmp/yamabiko-join.txt', text).then(function() {
				return ctl(['mesh-join']);
			}).then(function(out) {
				ui.showModal(_('Machines'), [E('pre', { 'style': 'white-space:pre-wrap' }, out || _('完成')), closeButton()]);
			}).catch(function(e) { notify(_('加入失败：') + e); });
		};
		o = s.taboption('machines', form.Button, '_mesh_leave', '');
		o.inputtitle = _('离开网络');
		o.inputstyle = 'remove';
		o.onclick = function() {
			return ctl(['mesh-leave']).then(function(out) {
				ui.showModal(_('Machines'), [E('pre', { 'style': 'white-space:pre-wrap' }, out || _('完成')), closeButton()]);
			});
		};

		/* Lanes: named exits usable as a rule destination. Embedded
		 * in the route tab (r26: standalone section showed under
		 * every tab). */
		o = settingsSection.taboption('route', form.SectionValue, '_lanes',
			form.GridSection, 'lane', _('Lanes（命名出口）'),
			_('命名出口（如 fast），分流规则去向可填此名。仅 TUN 模式。'));
		s = o.subsection;
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		o = s.option(form.Value, 'name', _('Lane 名'));
		o.placeholder = 'fast';
		o.rmempty = false;
		o.validate = function(section_id, value) {
			if (!/^[A-Za-z0-9_-]+$/.test(value || ''))
				return _('只能用字母、数字、-、_');
			var dup = uci.sections('yamabiko', 'lane').some(function(sec) {
				return sec['.name'] !== section_id && sec.name === value;
			});
			return dup ? _('已有同名 Lane，名称不能重复') : true;
		};
		o = s.option(form.ListValue, 'node', _('走哪台服务器'));
		uci.sections('yamabiko', 'server').forEach(function(sec) {
			if (sec.name) o.value(sec.name, sec.name);
		});
		o.rmempty = false;

		/* SOCKS device keys (core [socks-keys]), in the socks tab. */
		o = settingsSection.taboption('socks', form.SectionValue, '_socks_keys',
			form.GridSection, 'sockskey', _('SOCKS 设备密钥'),
			_('每台设备一把，当代理密码（用户名任意）；下方生成，只显示一次，删行即吊销。'));
		s = o.subsection;
		s.addremove = true;
		s.anonymous = true;
		o = s.option(form.Value, 'name', _('设备名'));
		o.placeholder = 'phone';
		o.rmempty = false;
		o.validate = function(section_id, value) {
			if (!/^[A-Za-z0-9_-]+$/.test(value || ''))
				return _('只能用字母、数字、-、_');
			var dup = uci.sections('yamabiko', 'sockskey').some(function(sec) {
				return sec['.name'] !== section_id && sec.name === value;
			});
			return dup ? _('已有同名设备，名称不能重复') : true;
		};
		o = s.option(form.Value, 'key', _('密钥'));
		o.password = true;
		o.rmempty = false;
		o.textvalue = function(section_id) {
			return this.cfgvalue(section_id) ? 'yb_••••' : '';
		};
		o.description = _('用下方按钮生成，不要手填。');

		s = settingsSection;
		o = s.taboption('socks', form.Value, '_key_name', _('设备名'));
		o.write = function() {};
		o.placeholder = _('设备名，如 phone');
		o = s.taboption('socks', form.Button, '_key_new', '');
		o.inputtitle = _('生成密钥');
		o.inputstyle = 'apply';
		o.onclick = function() {
			var el = document.querySelector('.yb-keygen input, [data-name="_key_name"] input');
			var name = el ? el.value.trim() : '';
			if (!name) { notify(_('先填设备名')); return; }
			return ctl(['socks-key-new', name]).then(function(out) {
				ui.showModal(_('SOCKS 设备密钥'), [
					E('pre', { 'style': 'white-space:pre-wrap' }, out || _('完成')),
					closeButton()
				]);
				setTimeout(function() { window.location.reload(); }, 4000);
			});
		};

		/* Keep status fresh without manual page reload (false 未运行
		 * after switching servers was a stale snapshot). */
		var pollCount = 0;
		poll.add(function() {
			pollCount++;
			var jobs = [ctl(['status-panel'])];
			/* Machines state refreshes at a lower rate (every 15s). */
			if (pollCount % 3 === 0)
				jobs.push(ctl(['mesh']).catch(function() { return ''; }));
			return Promise.all(jobs).then(function(res) {
				if (res[1] !== undefined) {
					try { mesh = JSON.parse(res[1] || 'null'); } catch (e) {}
					var mel = document.querySelector('[data-name="_mesh_status"] .cbi-value-field, [id$="-_mesh_status"] .cbi-value-field');
					if (mel && typeof meshOption !== 'undefined')
						mel.innerHTML = meshOption.cfgvalue();
				}
				var parsedNow = parseStatusPanel(res[0]);
				panel = parsedNow.panel;
				st = parsedNow.st;
				var el = document.querySelector('[data-name="_status"] .cbi-value-field, [id$="-_status"] .cbi-value-field');
				if (el) el.innerHTML = statusOption.cfgvalue();
			}).catch(function() {});
		}, 5);

		/* Button rows (r26): Argon renders each cbi-value as a
		 * full-width flex row, so Button options stack
		 * vertically no matter the inline-block CSS. Move the
		 * actual <button> nodes (click handlers ride along) into
		 * one flex row per group and hide the empty wrappers. */
		return m.render().then(function(node) {
			var groupRow = function(names, extraClass) {
				var first = node.querySelector('[data-name="' + names[0] + '"]');
				if (!first || !first.parentNode) return;
				var row = E('div', { 'class': 'yb-btnrow' + (extraClass ? ' ' + extraClass : '') });
				first.parentNode.insertBefore(row, first);
				names.forEach(function(name) {
					var wrap = node.querySelector('[data-name="' + name + '"]');
					if (!wrap) return;
					/* Move the WHOLE cbi-value wrapper, not the inner
					 * button/input: LuCI widgets read their value via
					 * node.querySelector('input').value on save, so
					 * detaching the input made form save throw
					 * "Cannot read properties of null (reading 'value')"
					 * (r26-r30). Wrapper intact = widget intact. */
					row.appendChild(wrap);
				});
			};
			groupRow(['_restart', '_diag', '_log', '_connections', '_flows',
				'_names', '_routetry', '_stats_history', '_ipv6block']);
			groupRow(['_server_sort', '_batch_delete', '_speedtest']);
			groupRow(['_mesh_new', '_mesh_join', '_mesh_leave']);
			groupRow(['_export', '_import']);
			groupRow(['_key_name', '_key_new'], 'yb-keygen');
			return node;
		});
	}
});
