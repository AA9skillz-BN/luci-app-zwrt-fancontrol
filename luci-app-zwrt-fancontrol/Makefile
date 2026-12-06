# SPDX-License-Identifier: MIT
# luci-app-zwrt-fancontrol —— ZWRT 通用多源智能风扇温控系统（全架构自包含包）
#
# 纯 ucode 守护进程 + rpcd-mod-ucode JSON RPC + LuCI 交互式温控曲线工作台。
# 自动探测 hwmon PWM（含真实 fan*_input 转速）、Linux thermal cooling_device、
# sysfs pwmchip 与可选的 GPIO 软 PWM（kmod-airpi-gpio-fan）。

include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-zwrt-fancontrol
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

PKG_LICENSE:=MIT
PKG_MAINTAINER:=AA9skillz-BN

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=ZWRT 通用智能风扇温控
  DEPENDS:=+luci-base +rpcd-mod-ucode +ucode +ucode-mod-fs +ucode-mod-uci
  PKGARCH:=all
endef

define Package/$(PKG_NAME)/description
  ZWRT 全架构通用智能风扇温控插件：自动发现 hwmon PWM、thermal cooling_device、
  sysfs pwmchip 及可选 GPIO 软 PWM 硬件接口，动态扫描全量温度传感器并兼容
  fm350d / modem_ctrl 5G 模组测温；提供平滑线性插值与经典阶梯双曲线模式、
  防抖迟滞、最小保持、启动防停转脉冲、高温强制守护与可视化交互调速台。
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
endef

define Build/Compile
endef

define Package/$(PKG_NAME)/conffiles
/etc/config/zwrt_fancontrol
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./root/etc/config/zwrt_fancontrol \
		$(1)/etc/config/zwrt_fancontrol

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./root/etc/init.d/zwrt-fancontrol \
		$(1)/etc/init.d/zwrt-fancontrol

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) ./root/etc/uci-defaults/99-zwrt-fancontrol \
		$(1)/etc/uci-defaults/99-zwrt-fancontrol

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./root/lib/upgrade/keep.d/luci-app-zwrt-fancontrol \
		$(1)/lib/upgrade/keep.d/luci-app-zwrt-fancontrol

	$(INSTALL_DIR) $(1)/usr/share/ucode/zwrt_fan
	$(INSTALL_DATA) ./root/usr/share/ucode/zwrt_fan/core.uc \
		$(1)/usr/share/ucode/zwrt_fan/core.uc

	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) ./root/usr/bin/zwrt-fand \
		$(1)/usr/bin/zwrt-fand
	$(INSTALL_BIN) ./root/usr/bin/zwrt-fanctl \
		$(1)/usr/bin/zwrt-fanctl
	$(INSTALL_BIN) ./root/usr/bin/airpi-fanctl \
		$(1)/usr/bin/airpi-fanctl

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/zwrt-fancontrol
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/zwrt-fancontrol/overview.js \
		$(1)/www/luci-static/resources/view/zwrt-fancontrol/overview.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/zwrt-fancontrol/overview.css \
		$(1)/www/luci-static/resources/view/zwrt-fancontrol/overview.css

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d
	$(INSTALL_DATA) ./root/usr/share/luci/menu.d/luci-app-zwrt-fancontrol.json \
		$(1)/usr/share/luci/menu.d/luci-app-zwrt-fancontrol.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/luci-app-zwrt-fancontrol.json \
		$(1)/usr/share/rpcd/acl.d/luci-app-zwrt-fancontrol.json

	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_DATA) ./root/usr/share/rpcd/ucode/zwrt-fancontrol.uc \
		$(1)/usr/share/rpcd/ucode/zwrt-fancontrol.uc
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
if [ -x /etc/uci-defaults/99-zwrt-fancontrol ]; then
	/etc/uci-defaults/99-zwrt-fancontrol >/dev/null 2>&1 || true
fi
/etc/init.d/zwrt-fancontrol enable >/dev/null 2>&1 || true
/etc/init.d/zwrt-fancontrol restart >/dev/null 2>&1 || true
rm -f /tmp/luci-indexcache* 2>/dev/null
rm -rf /tmp/luci-modulecache/* 2>/dev/null
/etc/init.d/rpcd reload >/dev/null 2>&1 || true
exit 0
endef

define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
/etc/init.d/zwrt-fancontrol stop >/dev/null 2>&1 || true
/etc/init.d/zwrt-fancontrol disable >/dev/null 2>&1 || true
exit 0
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
