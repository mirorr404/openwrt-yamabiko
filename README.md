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
插件不加转发规则（同 r6），局域网转发由上游核心 netcfg（iptables）处理；
IPv6 拦截用 ip6tables 独立链 YAMABIKO6，停止/禁用自动清理，升级自动删
r15 的 nft 表残留。不依赖 iptables-mod-conntrack-extra。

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

