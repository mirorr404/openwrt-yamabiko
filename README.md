# openwrt-yamabiko

[![Build](https://github.com/mirorr404/openwrt-yamabiko/actions/workflows/build.yml/badge.svg)](https://github.com/mirorr404/openwrt-yamabiko/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/mirorr404/openwrt-yamabiko)](https://github.com/mirorr404/openwrt-yamabiko/releases)

LuCI plugin + core packages for [yamabiko](https://github.com/AFK-in-RL/yamabiko),
the VPN client for a [tsubasa](https://github.com/AFK-in-RL/tsubasa) server:
TCP stream mode, domestic-direct split routing, and a LAN gateway, built for
lossy paths. x86_64 / aarch64; `.ipk` for OpenWrt 24.10 and older, `.apk`
for 25.12+.

---

## 这是什么

把 yamabiko 装到 OpenWrt 路由器上当客户端：路由器连 VPS 上的
tsubasa-tun 服务端，家里所有设备走隧道。相比逐包模式的
tsubasa-tun 客户端，yamabiko 有三个优势：

- **TCP 流模式**：服务端开 `-streams` 时，丢包线路上下载明显更快
  （上游数据：5% 丢包、100 Mbit/s 线路，流模式约 88，逐包 10–64）
- **国内直连分流**：`route.domestic = "cn"`，国内地址和国内域名
  自动直连，不绕 VPS（可在 LuCI 关掉）
- **局域网网关**：手机/电脑/电视不用逐个配，DNS 也自动分流

| 包 | 内容 |
|---|---|
| `yamabiko` | 核心程序（官方预编译静态二进制，x86_64 / aarch64） |
| `luci-app-yamabiko` | LuCI 界面（服务 → Yamabiko）+ UCI 配置 + procd 服务 |

支持的 OpenWrt 版本：

| OpenWrt | 包格式 | 安装命令 |
|---|---|---|
| 23.05 / 24.10 及更早 | `.ipk` | `opkg install` |
| 25.12 及更新（含 snapshot） | `.apk` | `apk add --allow-untrusted` |

> 没有 OpenWrt 25.10 正式版；24.10 的下一代是 25.12，包管理器
> 从 opkg 换成了 apk，`.ipk` 和 `.apk` 不能改名混用。

架构只支持 **x86_64** 和 **aarch64_generic**（上游只发
linux-amd64 / linux-arm64 预编译核心）。32 位 ARM、mips、riscv64
暂不支持。

当前版本 314.03（r16），与 310 / 312 / 313 服务端互通，
不用为互通强制同步升级服务端；但 314.03 含安全修复
（恶意/被入侵服务端可窃取其他节点密码、单个数据包可
打掉客户端，持密码者也可打掉服务端），建议 VPS 服务端
也同步升级到 314.03。

## 安装

从 [Releases](https://github.com/mirorr404/openwrt-yamabiko/releases)
下载对应架构和格式的两个包，上传到路由器：

```sh
# OpenWrt 24.10 及更早（ipk）
opkg update
opkg install yamabiko_314.03-16_x86_64.ipk luci-app-yamabiko_314.03-16_all.ipk
# aarch64 路由器改用：
# opkg install --force-architecture yamabiko_314.03-16_aarch64_generic.ipk luci-app-yamabiko_314.03-16_all.ipk

# OpenWrt 25.12+（apk，未签名包必须加 --allow-untrusted，LuCI 上传装不了）
apk update
apk add --allow-untrusted ./yamabiko-314.03-r16-x86_64.apk ./luci-app-yamabiko-314.03-r16.apk
# aarch64 路由器改用 yamabiko-314.03-r16-aarch64_generic.apk
```

依赖（kmod-tun、ip-full、iptables-nft、curl、ca-bundle）会由包管理器自动装。
插件自身的局域网转发/IPv6 拦截规则与上游同步使用 iptables 独立链
（filter/nat 的 `YAMABIKO`：LAN↔TUN 转发 + TUN 出口 masquerade；
ip6tables 的 `YAMABIKO6`：放行进隧道/链路本地/ULA/组播、拒绝其余转发），
停止/禁用自动清理，从 r15 升级会自动删掉旧 nft 表
（`inet yamabiko` / `inet yamabiko_ipv6`）残留。**不依赖
iptables-mod-conntrack-extra**（部分 24.10 源没有，装不上）：
established/related 规则是尽力而为，无 conntrack 匹配模块时自动跳过，
回程流量靠 TUN 接口规则放行，不影响转发。

## 使用

### 1. VPS 上起服务端

```sh
TSUBASA_PASSWORD='换成你的长随机密码' \
  tsubasa-tun -mode server -tun-addr 10.9.0.1/24 -gateway -fec -streams -multi
```

放行 UDP 15300 端口。`-streams` 必须开，流模式靠它。

### 2. 路由器上填客户端

LuCI **服务 → Yamabiko**：先在页面下方「服务器列表」添加服务端
（名称 / 地址如 `vps.example.com:15300` / 密码，每台必填自己的
密码），再在「当前服务器」下拉里选一台，启用，保存并应用。

**多服务器**：列表可添加多台，在「当前服务器」下拉里切换，
保存并应用后重启生效；删掉当前服务器会自动改用列表第一台。
「当前服务器」按服务器**名称**保存，所以名称不能重复；
改名后请在下拉里重新选择一次。
为避免截图或旁人看到时泄露，「当前服务器」和状态区只显示
服务器名称；列表中的地址只显示掩码（如 `1.2.*.*:****`、
`vps.***:****`），密码只显示 `••••`。点「编辑」进入编辑表单
才显示真实地址和密码（密码框默认隐藏，可点显示切换）。
`yamabiko-ctl status` 同样只输出名称和掩码地址，不输出密码。
掩码只是界面隐藏，真实值仍保存在权限 600 的
`/etc/config/yamabiko` 里。
旧版单服务器配置（默认服务器地址/密码）升级时会自动迁移成
列表第一项并设为当前服务器，不用手动处理。命令行等价配置：

```sh
uci add yamabiko server
uci set yamabiko.@server[-1].name='东京 VPS'
uci set yamabiko.@server[-1].address='vps2.example.com:15300'
uci set yamabiko.@server[-1].password='该服务器的密码'
uci set yamabiko.main.current='东京 VPS'
uci commit yamabiko
/etc/init.d/yamabiko restart
```

日志里出现 `the exit takes streams` 说明流模式生效；
出现 `PACKET MODE, NOT STREAMS` 说明服务端没开 `-streams`。

### 命令行

```sh
yamabiko-ctl status    # 运行状态
yamabiko-ctl log       # 最近日志
yamabiko-ctl update    # 从 GitHub 下载/更新 yamabiko 核心（校验 SHA256）
/etc/init.d/yamabiko restart
```

配置在 `/etc/config/yamabiko`（权限 600）。插件根据 UCI 生成
`/var/etc/yamabiko/yamabiko.toml` 并先用 `yamabiko -check` 校验，
生成的配置权限 600，含各节点密码（和面板写出的配置一样）；UCI 配置同样 600。

## 注意事项

- 已在 OpenWrt 24.10 x86_64 旁路由上真机使用（多服务器切换、
  流模式连接、局域网网关）。其他型号/架构未经真机验证；
  装不上或连不上，把路由器型号、架构（`uname -m`）、
  OpenWrt 版本和报错发 issue。
- 旁路由用法：旁路由关 DHCP、网关指主路由，设备网关/DNS 指
  旁路由；主路由 IPv6 RA 可能让设备绕过隧道，建议关掉或由
  旁路由接管。
- yamabiko 二进制约 17 MB，小闪存路由器可能装不下。
- FEC 会多用带宽，线路越差用得越多，这是抗丢包的代价。
- IPv6 默认被 yamabiko 拦在隧道口（防直连泄漏），局域网设备
  回落到 IPv4。
- 上游是 PolyForm Noncommercial 许可证，**仅限非商业使用**；
  握手协议是作者自研、未经第三方审查。介意的话不要用。

## 自己打包

不用 buildroot 也能打 ipk/apk（yamabiko 核心会自动从上游
Release 下载并校验 SHA256）：

```sh
scripts/build-ipk.sh dist
APK_BIN=/path/to/apk scripts/build-apk.sh dist   # 需要 apk-tools 3.x
```

也可以把 `luci-app-yamabiko/` 和 `yamabiko/` 放进 OpenWrt
buildroot 的 `package/` 下正常编译。

GitHub Actions 每周一检查上游新版，有新版自动打包并发布
Release（ipk + apk）。

## 卸载

```sh
opkg remove luci-app-yamabiko yamabiko   # 24.10 及更早
apk del luci-app-yamabiko yamabiko       # 25.12+
```


## r9 新增

- **一键诊断**：进程/TUN/路由/DNS/iptables 转发/IPv6 泄漏自检，中文结论可截图反馈
- **测速选最快**：逐台测延迟（只显示名称），一键切到最快服务器
- **看门狗**：核心/TUN 异常自动重启（退避防刷，原因记日志），设置里可关
- **流量统计**：今日 + 当前服务器累计，持久化 `/etc/yamabiko-stats`（5 分钟落盘一次）
- **配置备份/导入**：导出含密码请妥善保管；导入自动备份旧配置
- **IPv6 防泄漏检查**：IPv6 默认路由绕过隧道时状态区警告并给修复建议

## r10–r16

- r10：修 conntrack 误报（旧检测命令非法，装了也报缺），安装提示按 apk/opkg 自动选
- r11：IPv6 防泄漏三档（只警告/拦截/关闭检查，默认只警告）；拦截模式服务运行时用
  nft（无 nft 时 ip6tables）拒绝经本机转发的局域网 IPv6、停止自动清理，状态区
  一键拦截，诊断细化（默认路由出口、全局地址接口、RA/DHCPv6、规则是否下发）。
  旁路由且 IPv6 网关是主路由时流量不经本机，仍需主路由关 RA/DHCPv6
- r12/r13：状态提示分清原因；服务未启用时不再显示 IPv6 拦截待启用段
- r14：去掉 iptables-mod-conntrack-extra 硬依赖（部分 24.10 源没有，装不上）
- r15：插件转发/IPv6 规则改 nft 原生表，依赖改 nftables，状态/诊断改查 nft，
  不再报缺 conntrack；核心 netcfg 若仍调 iptables 属上游行为
- r16：插件转发/IPv6 规则改回 iptables 独立链（YAMABIKO/YAMABIKO6）与上游
  同步，依赖改 iptables-nft，状态/诊断改查 iptables；仍不加
  iptables-mod-conntrack-extra 依赖，established/related 无匹配模块时
  自动跳过；升级自动清理 r15 的 nft 表残留

## 实验版（单独维护）

正式版（`main` 分支）与实验版 **分开维护**（实验版分支已删除，仅保留 Pre-release 包）：

- **正式版**：只跟随上游核心版本升级，不加入 Windows 面板类功能；
  发布为普通 Release（如 `v314.03`，当前 r16）。
- **实验版**：在正式版基础上加入 Windows 面板同款功能（多节点无缝
  切换/自动故障转移、`tsubasa://` 链接导入、面板状态、规则表等），
  跟随核心版本 + 面板功能迭代；只发布为 **Pre-release**
  （如 [`v313.91-r8-exp`](https://github.com/mirorr404/openwrt-yamabiko/releases/tag/v313.91-r8-exp)），
  未经充分真机验证，尝鲜用，出问题请回正式版。
- 两条线分别发 Release / Pre-release，互不覆盖；实验版功能验证
  稳定后才考虑合入正式版。

## 许可证

上游 yamabiko / tsubasa：PolyForm Noncommercial License 1.0.0
（见 LICENSE / NOTICE）。本仓库的打包脚本和 LuCI 界面同样按
该许可证分发。

