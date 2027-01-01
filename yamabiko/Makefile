# SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
#
# Prebuilt upstream release binaries (static, CGO-free). Upstream needs
# Go 1.27.5+ to build from source, which OpenWrt feeds do not ship yet,
# so this package repackages the official linux amd64/arm64 archives and
# verifies them against the release SHA256SUMS values pinned below.
include $(TOPDIR)/rules.mk

PKG_NAME:=yamabiko
PKG_VERSION:=314.72
PKG_RELEASE:=31

ifeq ($(ARCH),x86_64)
  YAMABIKO_ARCH:=amd64
  PKG_HASH:=d726ba16d3a061c1724cf2051f36516e440137969aedad9ede237584da6d7cda
else ifeq ($(ARCH),aarch64)
  YAMABIKO_ARCH:=arm64
  PKG_HASH:=13d13a96c6b879ccbab84dce8f98aded84dadc0ee79b3508d263e830f412185a
endif

PKG_SOURCE:=yamabiko-$(PKG_VERSION)-linux-$(YAMABIKO_ARCH).tar.gz
PKG_SOURCE_URL:=https://github.com/AFK-in-RL/yamabiko/releases/download/v$(PKG_VERSION)/
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

PKG_LICENSE:=PolyForm-Noncommercial-1.0.0
PKG_LICENSE_FILES:=LICENSE NOTICE THIRD-PARTY-LICENSES.txt
PKG_MAINTAINER:=AFK-in-RL (upstream), OpenWrt packaging by Chow's Muse

include $(INCLUDE_DIR)/package.mk

define Package/yamabiko
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=VPN
  TITLE:=Yamabiko VPN client for tsubasa (TCP stream mode)
  URL:=https://github.com/AFK-in-RL/yamabiko
  DEPENDS:=+kmod-tun +ip-full +iptables-nft +curl +ca-bundle
endef

define Package/yamabiko/description
  Tsubasa carries IP traffic over links that lose, reorder or drop UDP
  packets, rebuilding lost packets with forward error correction and
  spreading a session over several routes. This package installs the
  yamabiko-tun full-IP VPN program (client and server modes). Use it with
  luci-app-yamabiko for a web UI, or run it by hand.
  Noncommercial use only (PolyForm Noncommercial License).
endef

define Build/Prepare
	@if [ -z "$(YAMABIKO_ARCH)" ]; then \
		echo "yamabiko: no prebuilt upstream binary for ARCH=$(ARCH) (only x86_64 and aarch64)"; \
		exit 1; \
	fi
	mkdir -p $(PKG_BUILD_DIR)
	$(TAR) -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR) --strip-components=1
endef

define Build/Compile
endef

define Package/yamabiko/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/yamabiko $(1)/usr/bin/yamabiko
	$(INSTALL_DIR) $(1)/usr/share/doc/yamabiko
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/LICENSE $(1)/usr/share/doc/yamabiko/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/NOTICE $(1)/usr/share/doc/yamabiko/
	$(INSTALL_DATA) $(PKG_BUILD_DIR)/THIRD-PARTY-LICENSES.txt $(1)/usr/share/doc/yamabiko/
endef

$(eval $(call BuildPackage,yamabiko))
