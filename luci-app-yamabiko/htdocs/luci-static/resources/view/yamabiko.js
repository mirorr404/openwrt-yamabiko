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
			ctl(['panel']).catch(function() { return ''; }),
			uci.load('yamabiko')
		]);
	},

	render: function(data) {
		var statusText = data[0];
		var panel = null;
		try { panel = JSON.parse(data[1] || 'null'); } catch (e) {}
		var prevTraffic = null;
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
				  (st.enabled === '1' ? '（已启用但没跑起来，看日志）' : '（未启用）');
			html += '<br/>版本：' + esc(st.version || 'not installed');
			if (st.server) html += '<br/>当前服务器：' + esc(st.server);
			if (running && st.mode)
				html += '<br/>模式：' + (st.mode === 'streams' ? 'TCP 流模式' : '逐包模式（服务端未开 -streams）');
			html += '<br/>TUN：' + esc(st.tun || 'yama0') + (st.tun_up === '1' ? ' 已启动 ' + esc(st.addr || '') : ' 未启动');
			if (st.rx_bytes) html += '<br/>流量：↓ ' + humanBytes(st.rx_bytes) + ' / ↑ ' + humanBytes(st.tx_bytes) + (st.rate ? '（' + esc(st.rate) + '）' : '');
			if (panel && panel.stats && panel.stats.rtt_ms)
				html += '<br/>隧道延迟：' + Math.round(panel.stats.rtt_ms) + ' ms（最低 ' + Math.round(panel.stats.min_rtt_ms || panel.stats.rtt_ms) + ' ms），丢包 ' + (panel.stats.loss_pct || 0).toFixed(2) + '%';
			if (panel && panel.active && panel.active !== st.server)
				html += '<br/>实际出口：' + esc(panel.active) + '（自动故障转移中）';
			if (panel && panel.waiting && panel.waiting.name)
				html += '<br/><span style="color:orange">正在等「' + esc(panel.waiting.name) + '」应答……</span>';
			if (st.conntrack === '0')
				html += '<br/><span style="color:orange"><strong>缺 conntrack 模块</strong>，局域网转发规则加不上。SSH 执行：<code>opkg update &amp;&amp; opkg install iptables-mod-conntrack-extra</code>（25.12 用 apk add），装完重启服务。</span>';
			return html;
		};

		o = s.option(form.Button, '_restart', _('重启服务'));
		o.inputtitle = _('重启');
		o.onclick = function() {
			return ctl(['restart']).then(function() {
				notify(_('Yamabiko 已重启，状态会自动刷新。'));
			});
		};

		/* Panel-style seamless switch: no restart, old connections
		 * finish on the old server. */
		uci.sections('yamabiko', 'server').forEach(function(sec, idx) {
			if (!sec.name) return;
			o = s.option(form.Button, '_switch_' + idx, _('切换到「' + sec.name + '」'));
			o.inputtitle = _('无缝切换');
			o.onclick = function() {
				notify(_('正在切换到「' + sec.name + '」，等新服务器应答……'));
				return ctl(['switch', sec.name]).then(function(out) {
					notify(out || _('已切换'));
				});
			};
		});

		o = s.option(form.Button, '_test', _('测试服务器延迟'));
		o.inputtitle = _('测试');
		o.onclick = function() {
			notify(_('正在逐台测试（ICMP）……'));
			return ctl(['test']).then(function(out) {
				ui.showModal(_('服务器延迟'), [
					E('pre', out || _('暂无服务器')),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_connections', _('当前连接'));
		o.inputtitle = _('连接');
		o.onclick = function() {
			return ctl(['connections']).then(function(out) {
				var text = out;
				try {
					var list = JSON.parse(out || '[]');
					text = list.length ? list.map(function(c) {
						return (c.proto || '') + ' ' + (c.app || '') + ' ' + (c.local || '') + ' -> ' + (c.remote || '');
					}).join('\n') : _('暂无连接');
				} catch (e) {}
				ui.showModal(_('当前连接（面板 Connections）'), [
					E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' }, text || _('服务未运行')),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_names', _('域名分流记录'));
		o.inputtitle = _('域名');
		o.onclick = function() {
			return ctl(['names']).then(function(out) {
				ui.showModal(_('域名分流记录（面板 Names）'), [
					E('pre', { 'style': 'max-height:60vh;overflow:auto;white-space:pre-wrap' }, (out || _('服务未运行')).substring(0, 20000)),
					closeButton()
				]);
			});
		};

		o = s.option(form.Button, '_check_update', _('检查核心更新'));
		o.inputtitle = _('检查');
		o.onclick = function() {
			return ctl(['check-update']).then(function(out) { notify(out || ''); });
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
		o.value('hk', _('香港地址直连'));
		o.value('tw', _('台湾地址直连'));
		o.value('jp', _('日本地址直连'));
		o.value('kr', _('韩国地址直连'));
		o.value('sg', _('新加坡地址直连'));
		o.value('us', _('美国地址直连'));
		o.value('none', _('不分流，全部走隧道'));
		o.default = 'cn';

		o = s.option(form.Value, 'tun_addr', _('隧道地址'));
		o.default = '10.9.0.2/24';
		o.validate = function(section_id, value) {
			return /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}(,[0-9a-fA-F:]+\/\d{1,3})?$/.test(value || '')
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

		o = s.option(form.Flag, 'verbose', _('详细日志'));
		o.default = '0';

		o = s.option(form.ListValue, 'ipv6', _('IPv6 处理'));
		o.value('block', _('拦截（设备回落 IPv4，防泄漏）'));
		o.value('direct', _('直连（不走隧道）'));
		o.value('tunnel', _('走隧道（隧道地址需带 IPv6，如 10.9.0.2/24,fd09::2/64）'));
		o.default = 'block';

		o = s.option(form.Flag, 'streams_udp', _('UDP 也走流模式'));
		o.default = '0';
		o.description = _('服务端代开 UDP。服务端不能转发 UDP 时用；旧服务端会让 HTTP/3 变慢。');

		o = s.option(form.Flag, 'streams_http3', _('放行 HTTP/3'));
		o.default = '0';
		o.description = _('默认告诉浏览器站点不支持 HTTP/3、改走 TCP 流模式，通常更快。');

		o = s.option(form.Value, 'max_rate', _('上行限速'));
		o.placeholder = '30M';
		o.validate = function(section_id, value) {
			return (!value || /^\d+[KMGkmg]?$/.test(value)) ? true : _('格式如 30M、500K，留空不限');
		};
		o.description = _('填线路实际上行速度，流模式不超速发送，丢包线路上更稳。留空不限。');

		o = s.option(form.DynamicList, 'dns', _('隧道 DNS'));
		o.placeholder = '1.1.1.1';
		o.description = _('经隧道询问的解析器，留空用 1.1.1.1 / 8.8.8.8。');

		o = s.option(form.DynamicList, 'names_domestic', _('国内 DNS'));
		o.placeholder = '223.5.5.5';
		o.description = _('直连域名在隧道外询问的解析器，支持 https://…/dns-query（DoH）。留空用默认。');

		o = s.option(form.DynamicList, 'direct', _('额外直连网段'));
		o.placeholder = '203.0.113.0/24';
		o.description = _('这些网段不走隧道（私网段已默认直连）。');

		o = s.option(form.DynamicList, 'rules', _('分流规则'));
		o.placeholder = 'suffix,example.com,direct';
		o.description = _('与 Windows 面板同一套规则，一行一条：suffix/domain/keyword/list/geosite/cidr/country/port/tcp/udp/device,对象,direct|proxy|block。如 suffix,baidu.com,direct、geosite,netflix,proxy、cidr,203.0.113.0/24,block。');

		s = m.section(form.TypedSection, 'yamabiko', _('导入服务器链接'));
		s.anonymous = true;
		o = s.option(form.TextValue, '_import_link', _('tsubasa:// 链接'));
		o.rows = 3;
		o.description = _('粘贴服务端 -link 生成的链接（或订阅里的一行），点导入加入服务器列表。');
		var importOption = o;
		o = s.option(form.Button, '_import', _('导入'));
		o.inputtitle = _('导入链接');
		o.onclick = function() {
			var el = document.querySelector('[data-name="_import_link"] textarea, [id$="-_import_link"] textarea');
			var text = el ? el.value : '';
			var added = 0, errors = [];
			text.split(/\s+/).forEach(function(link) {
				if (!link) return;
				var mm = link.match(/^tsubasa:\/\/([^@]+)@([^?#]+)(?:\?([^#]*))?(?:#(.*))?$/);
				if (!mm) { errors.push(link.substring(0, 30) + '…'); return; }
				var password, name;
				try {
					password = decodeURIComponent(mm[1]);
					name = mm[4] ? decodeURIComponent(mm[4]) : mm[2];
				} catch (e) { errors.push(link.substring(0, 30) + '…'); return; }
				var dup = uci.sections('yamabiko', 'server').some(function(sec) { return sec.name === name; });
				if (dup) name = name + '-' + Math.floor(Math.random() * 900 + 100);
				var sid = uci.add('yamabiko', 'server');
				uci.set('yamabiko', sid, 'name', name);
				uci.set('yamabiko', sid, 'address', mm[2]);
				uci.set('yamabiko', sid, 'password', password);
				added++;
			});
			if (!added) { notify(_('没有可导入的 tsubasa:// 链接')); return; }
			return uci.save().then(function() {
				notify(_('已导入 ' + added + ' 台服务器，刷新页面后在「当前服务器」里选择。' + (errors.length ? ' 以下没认出来：' + errors.join(' ') : '')));
				setTimeout(function() { location.reload(); }, 1500);
			});
		};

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
			return Promise.all([ctl(['status']), ctl(['panel']).catch(function() { return ''; })]).then(function(res) {
				var out = res[0];
				try { panel = JSON.parse(res[1] || 'null'); } catch (e) { panel = null; }
				var nst = {};
				(out || '').split('\n').forEach(function(line) {
					var i = line.indexOf('=');
					if (i > 0) nst[line.substring(0, i)] = line.substring(i + 1);
				});
				if (prevTraffic && nst.rx_bytes && prevTraffic.rx != null) {
					var dt = (Date.now() - prevTraffic.t) / 1000;
					if (dt > 0)
						nst.rate = '↓ ' + humanBytes(Math.max(0, (nst.rx_bytes - prevTraffic.rx) / dt)) + '/s ↑ ' + humanBytes(Math.max(0, (nst.tx_bytes - prevTraffic.tx) / dt)) + '/s';
				}
				prevTraffic = { rx: parseInt(nst.rx_bytes, 10), tx: parseInt(nst.tx_bytes, 10), t: Date.now() };
				if (JSON.stringify(nst) !== JSON.stringify(st) || panel) {
					st = nst;
					var el = document.querySelector('[data-name="_status"] .cbi-value-field, [id$="-_status"] .cbi-value-field');
					if (el) el.innerHTML = statusOption.cfgvalue();
				}
			}).catch(function() {});
		}, 5);

		return m.render();
	}
});
