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

当前正式版本 314.75（r39），与 310 / 312 / 313 / 314 服务端互通，
不用为互通强制同步升级服务端；部分改进（逐连接封锁应对、
长包受限线路提速）需两端都新，建议 VPS 服务端也同步
升级到 314.75。

## 安装

从 [Releases](https://github.com/mirorr404/openwrt-yamabiko/releases)
下载对应架构和格式的两个包，上传到路由器：

```sh
# OpenWrt 24.10 及更早（ipk）
opkg update
opkg install yamabiko_314.75-39_x86_64.ipk luci-app-yamabiko_314.75-39_all.ipk
# aarch64 路由器改用：
# opkg install --force-architecture yamabiko_314.75-39_aarch64_generic.ipk luci-app-yamabiko_314.75-39_all.ipk

# OpenWrt 25.12+（apk，未签名包必须加 --allow-untrusted，LuCI 上传装不了）
apk update
apk add --allow-untrusted ./yamabiko-314.75-r39-x86_64.apk ./luci-app-yamabiko-314.75-r39.apk
# aarch64 路由器改用 yamabiko-314.75-r39-aarch64_generic.apk
```

依赖（kmod-tun、ip-full、iptables-nft、curl、ca-bundle）会由包管理器自动装。
插件不加转发规则（同 r6），局域网转发由上游核心 netcfg（iptables）处理；
IPv6 拦截用 ip6tables 独立链 YAMABIKO6，停止/禁用自动清理，升级自动删
r15 的 nft 表残留。不依赖 iptables-mod-conntrack-extra。

## r39 正式版

r39 = r32 核心升 314.75（逐连接封锁应对、长包受限线路
提速、CPU 占用降低），并接入上游手动路由：LuCI 设置 >
基本新增「自动设置路由」，默认开、旧配置不变；关掉则
核心只建 TUN，不设路由/DNS/防火墙规则（[route]
auto = false，314.75 起连防火墙规则也不设），需自己设
路由，局域网网关同时失效。r33–r38 为实验版编号，
正式版跳过。其余与 r32 相同。

## r32 正式版

r32 = r31 接入上游 314.72 新增广告拦截：LuCI 设置 >
分流 / DNS 可选关闭 / 标准 / 强力，可加自定义拦截列表
（URL 或路径）与放行域名；默认关闭且未填列表时不写
[ads] 段，旧配置行为不变；等级或条目填错会中文报错
并阻止启动。诊断页显示广告拦截等级与个数（不显示
列表地址/域名）。其余与 r31 相同。

## r31 正式版

r31 = r26 线正式发布：链接/订阅导入、故障转移、每路径
RTT/流量、域名分流记录、规则表（除程序）、Lanes、Machines、
SOCKS、DNS 设置、并发测速、状态合并、流量图表、服务器
排序/批量、分标签页与布局优化；启用开关取消勾选立即停服，
保存并应用正常生效（修复按钮横排拆坏表单保存）。不含无缝
切换、一键更新、热设置。规则/依赖保持 r6 式（插件不加转发
规则、核心 iptables、IPv6 拦截 ip6tables、无 conntrack 依赖）。

## r26 本地构建（基于 r16 正式版）

r26 = r25 按真机截图修布局（功能/UCI/后端不变）：状态按钮、
排序/批量/测速、Machines、备份、生成密钥改为横排成组
（Argon 下 form.Button 逐行竖排，改为渲染后移入 flex 行）；
Lanes 移入「分流 / DNS」标签、SOCKS 设备密钥与生成移入
「SOCKS」标签，不再在标签页下方常显；状态精简（去掉 TUN
地址、PID、核心流量、最低延迟、逐路径明细，版本只显示
yamabiko 314.03，路径只显示条数与延迟范围）。

## r25 本地构建（基于 r16 正式版）

r25 = r24 全面优化 LuCI 布局（功能/UCI/后端不变）：状态置顶
紧凑三行（运行状态/当前服务器/模式、TUN/延迟/流量、小字版本
与路径），警告只在有问题时出现；服务器列表紧跟状态，排序/
批量删除/测速成组贴列表，启用+当前服务器选择行紧邻列表；
设置标签页字段按使用频率重排，导入/订阅/备份在「高级」；
按钮成组排列、短文字、主按钮只给重启/导入等最常用操作；
移动端表格紧凑防溢出（来源列移入编辑弹窗）、输入框全宽、
标签页横向滚动、触控高度 ≥36px、说明文字缩短。仍未发布。

## r24 本地构建（基于 r16 正式版）

r24 = r23 全面去重 LuCI 页面：按钮只显示一处文字（去掉与按钮
重名的行标签）；删「服务器管理」独立区与第二个服务器选择器
（导出链接进服务器编辑弹窗，排序/批量删除紧贴服务器列表）；
Machines 移入设置标签页；导出/导入配置备份移入「高级」与链接/
订阅导入同处；订阅「更新已存/拉取」合并为一个按钮；状态区
去掉重复流量/模式行；删「生成 SOCKS 密钥」独立标题（紧贴密钥
列表）。功能不变，仍未发布。

## r23 本地构建（基于 r16 正式版）

r23 = r22 修复导入链接/订阅重复显示：原独立区块在设置下方、切任何标签都可见，现只放在「设置 > 高级」标签内。

## r22 本地构建（基于 r16 正式版）

r22 = r21 再加 r17 线的 DNS 设置（LuCI 设置 > 分流 / DNS）：
隧道 DNS（IPv4 列表，留空默认 1.1.1.1 / 8.8.8.8）、国内 DNS 与
探测 DNS（IPv4，或 https://IP/dns-query 形式的 DoH；核心要求
DoH 主机填 IP、不能填域名/IPv6，填错会明确报错并阻止启动；
留空用核心默认）。其余与 r21 相同，仍不含无缝切换、一键更新、
热设置。

r21 = r20 再加五项：并发测速（并行 ping + 丢包 + 核心 RTT/丢包
综合排序）、状态与面板合并为一次 rpcd 请求轮询、近 7/30 天流量
历史小图表（统计保留 90 天过期清理）、服务器按名称排序/批量
删除/单台导出 tsubasa:// 链接、LuCI 设置分标签页（基本/SOCKS/
分流 / DNS/高级）且服务器列表靠前。仍不含无缝切换、一键更新、
热设置、ACL 分离、Kill Switch、备份加密、配置历史、国际化。

r20 从 r16 正式版源码出发，只加入八项：链接/订阅导入（手动拉取）、
多节点自动故障转移（手动换服务器仍是保存重启，无热切换按钮）、
核心路径 RTT/丢包/带宽/字节与 Flows/Connections、域名分流记录与
试算、规则表（除程序类 app/tree/lua）、Lanes、Machines、独立
SOCKS 模式（与多节点/Lanes/网关互斥，TUN 不能同时开 SOCKS）。
不含一键更新核心、热设置/热应用及其它审计优化。未真机验证前
不要当正式版发布。r20 另修两处：base64 订阅在无 base64 命令的
原版 OpenWrt 上走脚本内 awk 解码兜底（不加硬依赖）；安装/升级
脚本尊重 UCI enabled，手动禁用后升级/重启不再被重新启用
（首次安装仍建开机链接，默认 enabled=0 不自动运行）。

安全说明：服务器地址/端口/密码在界面、状态与诊断中掩码；
TUN 多节点模式下节点密码写在 tmpfs 生成配置
`/var/etc/yamabiko/yamabiko.toml`（权限 600，同 Windows 面板
生成的配置），SOCKS 模式密码只经环境变量传入。

## 许可证

上游 yamabiko / tsubasa：PolyForm Noncommercial License 1.0.0
（见 LICENSE / NOTICE）。本仓库的打包脚本和 LuCI 界面同样按
该许可证分发。

