'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require uci';
'require poll';

function ctl(args) {
	return fs.exec('/usr/libexec/yamabiko-ctl', args).then(function(res) {
		return (res.stdout || '') + (res.stderr || '');
	});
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

return view.extend({
	load: function() {
		return Promise.all([
			ctl(['status']).catch(function() { return ''; }),
			uci.load('yamabiko')
		]);
	},

	render: function(data) {
		var statusText = data[0];
		var m, s, o;
		var st = {};
		(statusText || '').split('\n').forEach(function(line) {
			var i = line.indexOf('=');
			if (i > 0) st[line.substring(0, i)] = line.substring(i + 1);
		});

		m = new form.Map('yamabiko', _('Yamabiko'),
			_('tsubasa 的 VPN 客户端：TCP 流模式 + 国内直连分流 + 局域网网关，专为丢包线路优化。' +
			  '服务端需在 VPS 上运行 tsubasa-tun 并开启 -streams -gateway -fec。'));

		s = m.section(form.TypedSection, 'yamabiko', _('状态'));
		s.anonymous = true;

		o = s.option(form.DummyValue, '_status', _('运行状态'));
		var statusOption = o;
		o.rawhtml = true;
		o.cfgvalue = function() {
			var running = st.running === '1';
			var html = running
				? '<span style="color:green"><strong>运行中</strong></span>' +
				  (st.pid ? ' (PID ' + esc(st.pid) + ')' : '') +
				  (st.uptime_s ? '，已运行 ' + humanUptime(st.uptime_s) : '')
				: '<span style="color:red"><strong>未运行</strong></span>' +
				  (st.enabled === '1' ? '（已启用但启动失败，点「查看日志」）' : '（先在下方打开「启用」）');
			html += '<br/>版本：' + esc(st.version || 'not installed');
			if (st.server) html += '<br/>当前服务器：' + esc(st.server);
			if (running && st.mode)
				html += '<br/>模式：' + (st.mode === 'streams' ? 'TCP 流模式' : '逐包模式（服务端未开 -streams）');
			html += '<br/>TUN：' + esc(st.tun || 'yama0') + (st.tun_up === '1' ? ' 已启动 ' + esc(st.addr || '') : ' 未启动');
			if (st.rx_bytes) html += '<br/>流量：↓ ' + humanBytes(st.rx_bytes) + ' / ↑ ' + humanBytes(st.tx_bytes);
			if (st.today_rx !== undefined)
				html += '<br/>今日流量：↓ ' + humanBytes(st.today_rx) + ' / ↑ ' + humanBytes(st.today_tx) +
					'；当前服务器累计：↓ ' + humanBytes(st.server_rx) + ' / ↑ ' + humanBytes(st.server_tx);
			if (st.ipv6_mode === 'block' && st.ipv6_blocked === '1')
				html += '<br/><span style="color:green"><strong>IPv6 拦截中</strong>，设备走 IPv4 隧道。（旁路由仍需主路由关 RA/DHCPv6）</span>';
			else if (st.ipv6_mode === 'block' && st.enabled === '1' && !running)
				html += '<br/><span style="color:orange"><strong>IPv6 拦截待生效</strong>：服务没跑起来，先看日志，服务恢复后自动拦截。</span>';
			else if (st.ipv6_mode === 'block' && st.enabled === '1')
				html += '<br/><span style="color:orange"><strong>IPv6 拦截失败</strong>：规则没下发，查 nft/ip6tables 是否可用，点「一键诊断」看详情。</span>';
			else if (st.ipv6_mode !== 'off' && st.ipv6_mode !== 'block' && st.ipv6_leak === '1')
				html += '<br/><span style="color:orange"><strong>IPv6 可能泄漏</strong>：设备可能绕过隧道。点「一键拦截 IPv6」，或主路由关 RA/DHCPv6。</span>';
			if (st.conntrack === '0') {
				var installCmd = (st.pkgmgr === 'apk')
					? 'apk update &amp;&amp; apk add iptables-mod-conntrack-extra'
					: 'opkg update &amp;&amp; opkg install iptables-mod-conntrack-extra';
				html += '<br/><span style="color:orange"><strong>缺 conntrack 模块</strong>，局域网转发受影响。SSH 执行 <code>' + installCmd + '</code> 后重启服务。</span>';
			}
			return html;
		};

		o = s.option(form.Button, '_restart', _('重启服务'));
		o.inputtitle = _('重启');
		o.onclick = function() {
			return ctl(['restart']).then(function() {
				notify(_('Yamabiko 已重启，状态会自动刷新。'));
			});
		};

		o = s.option(form.Button, '_update', _('下载 / 更新 yamabiko'));
		o.inputtitle = _('更新');
		o.description = _('从 GitHub Releases 下载适用于本机架构（x86_64 / aarch64）的 yamabiko 并校验 SHA256。已装 yamabiko 软件包时不需要。');
		o.onclick = function() {
			notify(_('正在下载 yamabiko，可能需要一会儿……'));
			return ctl(['update']).then(function(out) {
				ui.showModal(_('更新 yamabiko'), [
					E('pre', out || _('完成')),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_log', _('查看日志'));
		o.inputtitle = _('日志');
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

		o = s.option(form.Button, '_diag', _('一键诊断'));
		o.inputtitle = _('诊断');
		o.description = _('检查进程、TUN、路由、DNS、conntrack、IPv6 泄漏，结论可截图反馈。');
		o.onclick = function() {
			return ctl(['diag']).then(function(out) {
				ui.showModal(_('Yamabiko 自检'), [
					E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' }, out || _('无输出')),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_ipv6block', _('一键拦截 IPv6 泄漏'));
		o.inputtitle = _('拦截');
		o.description = _('把 IPv6 防泄漏设为「拦截」并重启服务：经本机转发的局域网 IPv6 被拒绝，设备回落 IPv4 走隧道。旁路由且 IPv6 网关是主路由时流量不经本机，仍需主路由关 RA/DHCPv6。');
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

		o = s.option(form.Button, '_speedtest', _('测速选最快'));
		o.inputtitle = _('测速');
		o.description = _('逐台 ping 服务器（只显示名称），测完可一键切到最快的。');
		o.onclick = function() {
			notify(_('正在逐台测速……'));
			return ctl(['speedtest']).then(function(out) {
				var rows = [], best = null;
				(out || '').split('\n').forEach(function(line) {
					var m = line.match(/^result=(.*)\|(timeout|[0-9.]+)$/);
					if (!m) return;
					rows.push({ name: m[1], ms: m[2] });
					if (m[2] !== 'timeout' && (!best || parseFloat(m[2]) < parseFloat(best.ms)))
						best = { name: m[1], ms: m[2] };
				});
				var body = rows.length
					? rows.map(function(r) {
						return r.name + '：' + (r.ms === 'timeout' ? '超时' : r.ms + ' ms');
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
					}, _('切到最快：') + best.name + ' (' + best.ms + ' ms)'));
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

		o = s.option(form.Button, '_export', _('导出配置备份'));
		o.inputtitle = _('导出');
		o.description = _('导出服务器列表和设置。备份文件含服务器密码，请妥善保管，不要发给别人。');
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

		o = s.option(form.Button, '_import', _('导入配置备份'));
		o.inputtitle = _('导入');
		o.description = _('从备份文件恢复服务器列表和设置，旧配置会自动备份。');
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

		s = m.section(form.NamedSection, 'main', 'yamabiko', _('设置'));
		s.addremove = false;

		o = s.option(form.Flag, 'enabled', _('启用'));
		o.rmempty = false;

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
			o.description = _('从下方「服务器列表」里选当前用的，保存并应用后重启生效。');
		} else {
			o.value('', _('（暂无服务器）'));
			o.default = '';
			o.description = _('服务器列表是空的：先在下方「服务器列表」里添加一台服务器，再回来这里选择。');
		}
		o.rmempty = false;

		o = s.option(form.ListValue, 'domestic', _('国内直连'));
		o.value('cn', _('中国大陆地址直连'));
		o.value('none', _('不分流，全部走隧道'));
		o.default = 'cn';

		o = s.option(form.Value, 'tun_addr', _('隧道地址'));
		o.default = '10.9.0.2/24';
		o.validate = function(section_id, value) {
			return /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/.test(value || '')
				? true : _('格式应为 IPv4/前缀，如 10.9.0.2/24');
		};
		o.description = _('每台客户端用不同地址，服务端常用 10.9.0.1/24。');

		o = s.option(form.Value, 'paths', _('并行路由数'));
		o.datatype = 'range(1,64)';
		o.default = '4';
		o.description = _('同时开几条 socket 路由，丢包线路上 4~8 较合适。');

		o = s.option(form.ListValue, 'transport', _('传输方式'));
		o.value('udp', 'UDP');
		o.value('auto', _('自动（UDP 不通时试 fake-TCP）'));
		o.value('faketcp', 'fake-TCP');
		o.default = 'udp';

		o = s.option(form.Flag, 'fec', _('前向纠错 (FEC)'));
		o.default = '1';
		o.description = _('两端都要开。这是抗丢包的核心，代价是多用一些带宽。');

		o = s.option(form.Flag, 'obfs', _('混淆 (obfs)'));
		o.default = '1';

		o = s.option(form.ListValue, 'look', _('外观伪装'));
		o.value('', _('不用（按 obfs 设置）'));
		o.value('quic', 'QUIC / HTTP3');

		o = s.option(form.Value, 'look_name', _('伪装站点名'));
		o.placeholder = 'www.example.org';
		o.description = _('配合 QUIC 伪装：一个支持 HTTP/3 的站点名，服务端最好监听 443。');
		o.depends('look', 'quic');

		o = s.option(form.Flag, 'lan_gateway', _('局域网设备走隧道'));
		o.default = '1';
		o.description = _('yamabiko 网关带局域网设备进隧道（国内地址仍直连）。关掉则只有路由器本身走隧道。');

		o = s.option(form.Flag, 'watchdog', _('看门狗自动重启'));
		o.default = '1';
		o.description = _('核心进程或隧道异常时自动重启服务（带退避，原因记入日志）。');

		o = s.option(form.ListValue, 'ipv6_mode', _('IPv6 防泄漏'));
		o.value('warn', _('只警告（默认）'));
		o.value('block', _('拦截：拒绝局域网 IPv6 转发绕过'));
		o.value('off', _('关闭检查'));
		o.default = 'warn';
		o.description = _('隧道是 IPv4 的，设备拿到 IPv6 会绕过。拦截在服务运行时拒绝经本机转发的局域网 IPv6（回落 IPv4），停止服务自动清理；旁路由且 IPv6 网关是主路由时流量不经本机，仍需主路由关 RA/DHCPv6。');

		o = s.option(form.Flag, 'verbose', _('详细日志'));
		o.default = '0';

		s = m.section(form.GridSection, 'server', _('服务器列表'));
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;
		s.description = _('添加多台 tsubasa 服务端，在上方「当前服务器」里切换。删除当前正在用的服务器后会自动改用列表第一台。列表中地址和密码已隐藏，点编辑才显示真实值。');

		o = s.option(form.Value, 'name', _('名称'));
		o.placeholder = _('如：东京 VPS');
		o.rmempty = false;
		o.description = _('名称不能重复：「当前服务器」按名称选择。改名后请在上方重新选择当前服务器。');
		o.validate = function(section_id, value) {
			value = (value || '').trim();
			if (!value) return _('名称不能为空');
			if (/[=\n\r]/.test(value)) return _('名称不能包含 = 或换行');
			var dup = uci.sections('yamabiko', 'server').some(function(sec) {
				return sec['.name'] !== section_id && (sec.name || '').trim() === value;
			});
			return dup ? _('已有同名服务器，名称不能重复') : true;
		};

		o = s.option(form.Value, 'address', _('地址'));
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
		o.description = _('必填，每台服务器填自己的密码，两端必须一致。建议用长随机字符串，不要和其它服务共用。');

		/* Keep status fresh without manual page reload (false 未运行
		 * after switching servers was a stale snapshot). */
		poll.add(function() {
			return ctl(['status']).then(function(out) {
				var nst = {};
				(out || '').split('\n').forEach(function(line) {
					var i = line.indexOf('=');
					if (i > 0) nst[line.substring(0, i)] = line.substring(i + 1);
				});
				if (JSON.stringify(nst) !== JSON.stringify(st)) {
					st = nst;
					var el = document.querySelector('[data-name="_status"] .cbi-value-field, [id$="-_status"] .cbi-value-field');
					if (el) el.innerHTML = statusOption.cfgvalue();
				}
			}).catch(function() {});
		}, 5);

		return m.render();
	}
});
