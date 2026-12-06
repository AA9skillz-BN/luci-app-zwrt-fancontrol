# luci-app-zwrt-fancontrol

**ZWRT 全架构通用智能风扇温控插件**（单仓双包：通用控制与 LuCI 工作台 `luci-app-zwrt-fancontrol` + 可选 AP3000M 16GB 软 PWM 内核驱动 `kmod-airpi-gpio-fan`）。

基于 [LianXia233/luci-app-airpi3000m-fancontrol](https://github.com/LianXia233/luci-app-airpi3000m-fancontrol) 的散热安全理念与 AirPi AP3000M 实测调优经验全面重构，采用**纯 `ucode` 守护进程 + 原生 `rpcd-mod-ucode` JSON RPC + 零重载交互式温控工作台**，彻底解除对特定 CPU 架构与 Rust 工具链的依赖。

## 核心特性

### 1. 双层解耦，全架构通用
- **`luci-app-zwrt-fancontrol`（`PKGARCH:=all`）**：纯 `ucode` + LuCI 前端，零跨架构编译，支持 x86_64、ARM64（MT798x / RK3588 / 树莓派 / IPQ）、MIPS、RISC-V 等全部 OpenWrt / ImmortalWrt / ZWRT 机型，支持 ImageBuilder 秒级 Fast-Repack。
- **`kmod-airpi-gpio-fan`（可选板级子包）**：位于 `airpi-gpio-fan/`，仅限 `@TARGET_mediatek_filogic`（AP3000M 16GB GPIO 540 软 PWM），非 AP3000M 机型完全无需安装。

### 2. 主流硬件接口自动探测（4 类后端）
1. **`hwmon` 硬件 PWM**：自动发现 `/sys/class/hwmon/hwmon*/pwm*`（覆盖 `pwm-fan`、`nct6775`、`it87`、`emc2305` 等），自动接管 `pwm*_enable=1`，并在硬件具备 4 线测速针脚（`fan*_input`）时**自动展示真实 RPM**（无测速针脚绝不伪造 RPM / dBA / CFM）。
2. **Linux `thermal cooling_device`**：自动适配离散散热档位风扇（`pwm-fan` / `gpio-fan`）。
3. **原生 `sysfs pwmchip`**：自动按 `period` 动态换算占空比，无需硬编码 `0..255`。
4. **GPIO 软 PWM（`kmod-airpi-gpio-fan`）**：兼容 `/sys/kernel/duty_cycle`，在 AP3000M 16GB 自动优先启用；双驱动共存时给出明确冲突提示。

### 3. 动态多源测温与可靠控温算法
- 自动扫描全部 `hwmon*/temp*_input` 与去重后的 `thermal_zone*/temp`（CPU/SoC、Wi-Fi 2.4G/5G、以太网 PHY、NVMe/SATA 等），并兼容 **`fm350d`** 与 **`modem_ctrl`** 低频读取 5G 模组温度。
- **真实展示、严格过滤**：对固定报 `0°C` 或超出 `[1°C, 150°C]` 的异常节点（如 AP3000M `cpu_thermal`），界面如实展示读数并自动排除出控温仲裁。
- **双曲线模式**：默认 **平滑线性插值（Linear）**，一键可切 **经典阶梯（Stepped）**，支持 2~6 个自定义拐点。
- **默认继承 AP3000M 实测防抖基准**：`ZWRT 均衡` 预设（`35°C:64 / 50°C:128 / 68°C:192 / 85°C:255`，降速迟滞 `4°C`，最小保持 `60s`，默认日志等级 `1`）。
- **启动防停转脉冲（Kickstart）** + **三重冷却优先安全底线**（`crit_guard` ≥95°C 强制满速、`fail_duty` 传感失效兜底、`stop_duty=64` 停机保底）。

### 4. 三工作区极简交互 UI（无缝契合 `luci-theme-zwrt`）
- **实时操控台**：变速旋转矢量扇叶 + 快捷模式分段条 + 内联无极滑块 + 多源热区卡片 + **开屏即现的 30 分钟双轴历史趋势图**（守护进程 `/tmp` 环形缓存，零闪存磨损）。
- **温控曲线工坊**：场景预设卡片 + **支持鼠标/触屏直接拖拽控制点的 SVG 曲线编辑器**（叠加实时工况点、迟滞参考线与高温守护线）+ 零刷新原子保存。
- **硬件与诊断**：驱动体检、传感器仲裁矩阵、**5 秒满速硬件自检**、精简日志与 JSON 配置导入导出。

## 固件选包示例

```text
# 通用 ZWRT 机型（x86 / RK3588 / 树莓派 / 其他 MT798x）
CONFIG_PACKAGE_luci-app-zwrt-fancontrol=y

# AirPi AP3000M（同时兼容 8GB 硬件 PWM 与 16GB GPIO 软 PWM）
CONFIG_PACKAGE_luci-app-zwrt-fancontrol=y
CONFIG_PACKAGE_kmod-hwmon-pwmfan=y
CONFIG_PACKAGE_kmod-airpi-gpio-fan=y
```

## 命令行与 RPC

```sh
zwrt-fanctl status [--json]
zwrt-fanctl mode auto
zwrt-fanctl mode manual 128
zwrt-fanctl preset balanced
zwrt-fanctl selftest 5
zwrt-fanctl sensors
zwrt-fanctl adapters

ubus call luci.zwrt_fancontrol status
ubus call luci.zwrt_fancontrol history
```

旧版 `/etc/config/airpi-fan` 在升级安装后将由 `/etc/uci-defaults/99-zwrt-fancontrol` 自动迁移，并保留轻量 `/usr/bin/airpi-fanctl status` 兼容层供第三方仪表盘过渡调用。

## 致谢与许可

- 用户态控制与 LuCI 插件（`luci-app-zwrt-fancontrol/`）采用 **MIT License**。
- 可选内核驱动模块（`airpi-gpio-fan/`）源自 [LianXia233/luci-app-airpi3000m-fancontrol](https://github.com/LianXia233/luci-app-airpi3000m-fancontrol) 社区作品，遵循 **GPL-2.0-only** 许可。
