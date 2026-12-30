# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
include $(TOPDIR)/rules.mk

LUCI_TITLE:=LuCI support for Yamabiko (UDP tunnel for bad network paths)
LUCI_DEPENDS:=+kmod-tun +ip-full +nftables +curl +ca-bundle
LUCI_PKGARCH:=all
PKG_RELEASE:=15

include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
