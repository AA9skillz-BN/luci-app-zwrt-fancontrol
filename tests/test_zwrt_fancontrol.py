"""Regression test suite for AA9skillz-BN/luci-app-zwrt-fancontrol (dual-package repo)."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

REPO = Path(__file__).resolve().parents[1]
PKG = REPO / "luci-app-zwrt-fancontrol"
KMOD = REPO / "airpi-gpio-fan"
NODE = shutil.which("node")
UCODE = os.environ.get("UCODE_TEST_BIN") or shutil.which("ucode")
UCODE_LIB_DIR = os.environ.get("UCODE_LIB_DIR")


def write_lf(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.replace("\r\n", "\n").encode("utf-8"))
    return path


class PackageContractTests(unittest.TestCase):
    def test_shell_scripts_pass_sh_n(self):
        scripts = [
            PKG / "root/etc/init.d/zwrt-fancontrol",
            PKG / "root/etc/uci-defaults/99-zwrt-fancontrol",
            PKG / "root/usr/bin/airpi-fanctl",
        ]
        for path in scripts:
            with self.subTest(script=path.name):
                res = subprocess.run(["sh", "-n", str(path)], text=True, capture_output=True)
                self.assertEqual(res.returncode, 0, res.stderr)

    def test_manifests_and_dual_package_makefiles(self):
        menu = json.loads((PKG / "root/usr/share/luci/menu.d/luci-app-zwrt-fancontrol.json").read_text(encoding="utf-8"))
        self.assertIn("admin/status/zwrt-fancontrol", menu)
        self.assertEqual(menu["admin/status/zwrt-fancontrol"]["action"]["path"], "zwrt-fancontrol/overview")

        acl = json.loads((PKG / "root/usr/share/rpcd/acl.d/luci-app-zwrt-fancontrol.json").read_text(encoding="utf-8"))
        entry = acl["luci-app-zwrt-fancontrol"]
        for m in ("status", "history", "logs", "export_config"):
            self.assertIn(m, entry["read"]["ubus"]["luci.zwrt_fancontrol"])
        for m in ("set_mode", "set_override", "set_config", "apply_preset", "selftest", "service_action", "import_config", "reset_defaults", "clear_logs", "test_webhook"):
            self.assertIn(m, entry["write"]["ubus"]["luci.zwrt_fancontrol"])
        self.assertIn("zwrt_fancontrol", entry["write"]["uci"])

        # Main package is universal (PKGARCH:=all) and does NOT hard-depend on kmod-airpi-gpio-fan
        mk = (PKG / "Makefile").read_text(encoding="utf-8")
        self.assertIn("PKG_NAME:=luci-app-zwrt-fancontrol", mk)
        self.assertIn("PKG_VERSION:=1.5.0", mk)
        self.assertIn("PKGARCH:=all", mk)
        depends_lines = [ln for ln in mk.splitlines() if "DEPENDS:=" in ln]
        self.assertTrue(depends_lines)
        for ln in depends_lines:
            self.assertNotIn("kmod-airpi-gpio-fan", ln)
            self.assertNotIn("mediatek", ln)
        for needle in (
            "/usr/share/ucode/zwrt_fan",
            "core.uc",
            "zwrt-fand",
            "zwrt-fanctl",
            "airpi-fanctl",
            "overview.js",
            "overview.css",
            "zwrt-fancontrol.uc",
            "99-zwrt-fancontrol",
        ):
            self.assertIn(needle, mk)

        # Companion kernel module is strictly optional and scoped to mediatek_filogic
        kmod_mk = (KMOD / "Makefile").read_text(encoding="utf-8")
        self.assertIn("PKG_NAME:=airpi-gpio-fan", kmod_mk)
        self.assertIn("DEPENDS:=@TARGET_mediatek_filogic", kmod_mk)
        self.assertTrue((KMOD / "src/airpi-gpio-fan.c").is_file())
        self.assertTrue((KMOD / "src/Makefile").is_file())

    def test_ucode_no_nul_regex_literals(self):
        """Newer ImmortalWrt ucode rejects NUL bytes inside regex literals (e.g. /\\x00/g)."""
        uc_files = [
            PKG / "root/usr/share/ucode/zwrt_fan/core.uc",
            PKG / "root/usr/share/rpcd/ucode/zwrt-fancontrol.uc",
            PKG / "root/usr/bin/zwrt-fand",
            PKG / "root/usr/bin/zwrt-fanctl",
        ]
        for path in uc_files:
            with self.subTest(ucode_file=path.name):
                src = path.read_text(encoding="utf-8")
                self.assertNotRegex(src, r"/[^/\n]*\\x00[^/\n]*/", f"{path.name} must not use NUL byte inside regex literal")
                self.assertNotIn("(?:", src, f"{path.name} must not use PCRE non-capturing groups")
                self.assertNotRegex(src, r"/[^/\n]*\[[^\]]*\\[sdw]", f"{path.name} must not use \\s/\\d/\\w inside [...]")
                for js_meth in (".toUpperCase(", ".toLowerCase(", ".startsWith(", ".endsWith(", ".includes("):
                    self.assertNotIn(js_meth, src, f"{path.name} must not use JS string method {js_meth}")

    def test_default_uci_preserves_ap3000m_tuned_baseline(self):
        cfg = (PKG / "root/etc/config/zwrt_fancontrol").read_text(encoding="utf-8")
        for needle in (
            "option curve_mode 'linear'",
            "option preset 'balanced'",
            "option curve_points '35:64 50:128 68:192 85:255'",
            "option temp_mid '68'",
            "option hysteresis '4'",
            "option min_hold '60'",
            "option stop_duty '64'",
            "option temp_crit '95'",
            "option pwm_invert '0'",
            "option min_spin_duty '0'",
            "option log_level '1'",
        ):
            self.assertIn(needle, cfg)

    def test_v150_init_cli_daemon_and_kmod_contracts(self):
        init_src = (PKG / "root/etc/init.d/zwrt-fancontrol").read_text(encoding="utf-8")
        self.assertIn("cmd.seq.tmp", init_src, "init.d must write cmd.seq atomically via tmp+mv")
        self.assertIn("pwmchip", init_src)
        self.assertIn("apply_stop_duty_all", init_src)
        self.assertIn("driver_path", init_src)
        self.assertIn("pwm_invert", init_src)

        fand_src = (PKG / "root/usr/bin/zwrt-fand").read_text(encoding="utf-8")
        self.assertIn("fan_overheat_resolved", fand_src)
        self.assertIn("fan_stall_resolved", fand_src)
        self.assertIn("async: true", fand_src)
        self.assertIn("!forced", fand_src)
        self.assertIn("let woke = wake_flag", fand_src, "Imp #6: must snapshot wake_flag before clearing it")
        self.assertIn("seq_changed || woke ||", fand_src, "Imp #6: USR1/HUP must trigger UCI reload")

        fanctl_src = (PKG / "root/usr/bin/zwrt-fanctl").read_text(encoding="utf-8")
        self.assertIn("clear_temp_override(true)", fanctl_src)
        self.assertIn("daily_stats", fanctl_src)

        airpi_src = (PKG / "root/usr/bin/airpi-fanctl").read_text(encoding="utf-8")
        self.assertIn("临时覆写", airpi_src)

        core_src = (PKG / "root/usr/share/ucode/zwrt_fan/core.uc").read_text(encoding="utf-8")
        self.assertIn("VERSION = '1.5.0'", core_src)
        self.assertIn("umask 077", core_src)
        self.assertIn("curl -K", core_src)
        self.assertIn("hmac_sha256_b64", core_src, "Crit #1: Feishu HMAC-SHA256 must run in pure ucode without secret on openssl argv")
        self.assertNotIn("-hmac ", core_src, "Crit #1: must never pass HMAC secret on openssl argv")
        self.assertNotIn("printf '%s' ' + shell_sq(cfg_text)", core_src, "Crit #1: must never pass curl -K config on sh -c argv")
        self.assertNotIn("printf '%s' ' + shell_sq(body_json)", core_src, "Crit #1: must never pass webhook body on sh -c argv")
        self.assertIn("self_pid_str", core_src, "Crit #1: webhook temp files must include PID")
        self.assertIn("/[\\r\\n]/g", core_src, "Crit #1: curl_cfg_esc must strip CR/LF")
        self.assertNotIn("wh_payload.json", core_src, "must not use fixed shared wh_payload.json path")

        # Imp #9: apply_stop_duty_all with explicit driver_path must not clobber sibling pwmchip channels
        self.assertIn("handled=1", init_src, "Imp #9: apply_stop_duty_all must track handled=1 when driver_path succeeds")

        kmod_src = (KMOD / "src/airpi-gpio-fan.c").read_text(encoding="utf-8")
        self.assertIn("cycle_set", kmod_src)
        self.assertIn("period_set", kmod_src)
        self.assertIn("module_param_cb(cycle", kmod_src)
        self.assertIn("module_param_cb(period", kmod_src)
        self.assertIn("fan_apply_output_locked", kmod_src)

    def test_frontend_css_and_js_behavioral_suite(self):
        js_path = PKG / "htdocs/luci-static/resources/view/zwrt-fancontrol/overview.js"
        css_path = PKG / "htdocs/luci-static/resources/view/zwrt-fancontrol/overview.css"
        css_text = css_path.read_text(encoding="utf-8")
        self.assertNotIn("backdrop-filter", css_text)
        self.assertNotIn("#333", css_text)
        self.assertNotIn("#e6e6e6", css_text)
        self.assertIn(".zfan-page", css_text)
        self.assertIn("--zf-bg", css_text)

        if NODE:
            syn = subprocess.run([NODE, "--check", str(js_path)], text=True, capture_output=True)
            self.assertEqual(syn.returncode, 0, syn.stderr)
            beh = subprocess.run(
                [NODE, str(REPO / "tests/fancontrol-ui-test.js"), str(js_path)],
                text=True,
                capture_output=True,
            )
            self.assertEqual(beh.returncode, 0, beh.stdout + beh.stderr)
            self.assertIn("passed", beh.stdout)

    def test_uci_defaults_migrates_legacy_airpi_fan_idempotently(self):
        script_src = (PKG / "root/etc/uci-defaults/99-zwrt-fancontrol").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            patched = (
                script_src.replace("/etc/config/zwrt_fancontrol", "$TASK_TMP/new_cfg")
                .replace("/etc/config/airpi-fan", "$TASK_TMP/old_cfg")
                .replace("/etc/init.d/airpi-fancontrol", "$TASK_TMP/old_init")
                .replace("/etc/init.d/zwrt-fancontrol", "$TASK_TMP/new_init")
                .replace("/etc/fanvall", "$TASK_TMP/fanvall")
                .replace("/usr/bin/fanspeed.conf", "$TASK_TMP/fanspeed.conf")
            )
            (root / "old_cfg").write_text("config fan 'settings'\n", encoding="utf-8")
            (root / "new_cfg").write_text("config fan 'main'\n", encoding="utf-8")
            (root / "fanvall").write_text("2\n", encoding="utf-8")
            for init_name in ("old_init", "new_init"):
                p = write_lf(root / init_name, f"#!/bin/sh\necho {init_name}:$* >> \"$TASK_TMP/init.log\"\n")
                p.chmod(0o755)
            harness = '''
uci() {
    printf '%s\\n' "$*" >> "$TASK_TMP/uci.log"
    if [ "$1" = "-q" ]; then shift; fi
    case "$1:$2" in
        get:zwrt_fancontrol.main.migrated) [ -f "$TASK_TMP/migrated" ] && echo 1 || return 1 ;;
        get:airpi-fan.settings.fan_driver) echo "pwm" ;;
        get:airpi-fan.settings.temp_low) echo "48" ;;
        get:airpi-fan.settings.temp_mid) echo "66" ;;
        get:airpi-fan.settings.temp_high) echo "84" ;;
        get:airpi-fan.settings.duty_idle) echo "60" ;;
        get:airpi-fan.settings.duty_low) echo "120" ;;
        get:airpi-fan.settings.duty_mid) echo "188" ;;
        get:airpi-fan.settings.duty_high) echo "255" ;;
        get:airpi-fan.settings.hysteresis) echo "5" ;;
        get:airpi-fan.settings.min_hold) echo "70" ;;
        get:airpi-fan.settings.stop_duty) echo "72" ;;
        set:zwrt_fancontrol.main.migrated=1) touch "$TASK_TMP/migrated" ;;
        *) return 0 ;;
    esac
}
logger() { :; }
''' + patched.replace("#!/bin/sh\n", "", 1)
            sh_path = write_lf(root / "run.sh", harness)
            env = os.environ.copy()
            env["TASK_TMP"] = root.as_posix()
            res = subprocess.run(["sh", str(sh_path)], text=True, capture_output=True, env=env)
            self.assertEqual(res.returncode, 0, res.stderr)
            uci_log = (root / "uci.log").read_text(encoding="utf-8")
            self.assertIn("set zwrt_fancontrol.main.driver=hwmon", uci_log)
            self.assertIn("set zwrt_fancontrol.main.curve_points=33:60 48:120 66:188 84:255", uci_log)
            self.assertIn("set zwrt_fancontrol.main.hysteresis=5", uci_log)
            self.assertIn("set zwrt_fancontrol.main.min_hold=70", uci_log)
            self.assertIn("set zwrt_fancontrol.main.stop_duty=72", uci_log)
            self.assertIn("set zwrt_fancontrol.main.mode=manual", uci_log)
            self.assertIn("set zwrt_fancontrol.main.manual_duty=192", uci_log)
            init_log = (root / "init.log").read_text(encoding="utf-8")
            self.assertIn("old_init:stop", init_log)
            self.assertIn("old_init:disable", init_log)
            self.assertIn("new_init:enable", init_log)


@unittest.skipUnless(UCODE, "ucode runtime required (installed by CI)")
class UcodeEngineTests(unittest.TestCase):
    def run_ucode(self, script_body: str, env_extra=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            # Strip `import { cursor } from 'uci';` so tests run cleanly without libuci
            core_src = (PKG / "root/usr/share/ucode/zwrt_fan/core.uc").read_text(encoding="utf-8")
            core_src = re.sub(r"^import \{ cursor \} from 'uci';$", "", core_src, flags=re.M)
            write_lf(root / "lib/zwrt_fan/core.uc", core_src)

            rpc_src = (PKG / "root/usr/share/rpcd/ucode/zwrt-fancontrol.uc").read_text(encoding="utf-8")
            write_lf(root / "rpc.uc", rpc_src)

            runner = write_lf(root / "test.uc", script_body.replace("__TMP__", root.as_posix()))
            cmd = [UCODE, "-L", f"{root / 'lib'}/*.uc"]
            if UCODE_LIB_DIR:
                cmd += ["-L", f"{UCODE_LIB_DIR}/*.so"]
            cmd.append(str(runner))
            env = os.environ.copy()
            if env_extra:
                env.update(env_extra)
            return subprocess.run(cmd, text=True, capture_output=True, env=env)

    def test_universal_hardware_probing_sensors_and_control_algorithms(self):
        with tempfile.TemporaryDirectory() as sys_tmp, tempfile.TemporaryDirectory() as run_tmp:
            sys_root = Path(sys_tmp)
            # Fixture 1: AP3000M 8GB (hwmon pwmfan, broken 0°C cpu_thermal + thermal_zone0 duplicate, mt7915 65°C, mdio 39°C, mock modem 44°C)
            write_lf(sys_root / "tmp/sysinfo/board_name", "airpi,ap3000m\n")
            write_lf(sys_root / "tmp/sysinfo/model", "AirPi AP3000M\n")
            write_lf(sys_root / "sys/block/mmcblk0/size", "15269888\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/name", "mdio_bus:01\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/temp1_input", "39000\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon1/name", "cpu_thermal\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon1/temp1_input", "0\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon2/name", "pwmfan\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon2/pwm1", "128\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon2/pwm1_enable", "2\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon3/name", "mt7915_phy0\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon3/temp1_input", "63000\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon4/name", "mt7915_phy1\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon4/temp1_input", "68000\n")
            write_lf(sys_root / "sys/class/thermal/thermal_zone0/type", "cpu-thermal\n")
            write_lf(sys_root / "sys/class/thermal/thermal_zone0/temp", "0\n")
            write_lf(sys_root / "sys/class/thermal/cooling_device0/type", "pwm-fan\n")
            write_lf(sys_root / "sys/class/thermal/cooling_device0/max_state", "3\n")
            write_lf(sys_root / "sys/class/thermal/cooling_device0/cur_state", "1\n")
            write_lf(sys_root / "tmp/zwrt-fan-mock-modem-temp", "44.5\n")

            # Also add an x86-style hwmon tach & pwmchip in second sub-check inside the script
            script = r'''
import * as core from 'zwrt_fan.core';

let cfg = core.default_config();
let binfo = core.board_info();
assert(binfo.is_ap3000m == true && binfo.is_ap3000m_16g == false);

// 1. Adapter auto-selection prefers hwmon pwmfan on 8GB AP3000M, writes pwm1_enable=1
let adapters = core.detect_adapters();
assert(length(adapters) >= 2);
let active = core.select_adapter(cfg, adapters, binfo);
assert(active.type == 'hwmon' && active.path == '/sys/class/hwmon/hwmon2/pwm1');

let wr = core.write_adapter_duty(active, 192);
assert(wr.ok == true && wr.actual_duty == 192 && wr.readback_ok == true && wr.rpm == null);
let rb = core.read_adapter_state(active);
assert(rb.duty == 192 && rb.pwm_enable == 1 && rb.rpm == null);

// 2. Sensor discovery deduplicates thermal_zone0 cpu-thermal, filters 0°C cpu_thermal, includes modem 44.5°C
let sum = core.discover_and_read_sensors(cfg, {}, 1000);
assert(sum.total_count == 5, 'expected 5 sensors (mdio, cpu_thermal, phy0, phy1, modem), got ' + sum.total_count);
assert(sum.peak_temp == 68.0 && sum.dominant_id == 'hwmon:hwmon4:mt7915_phy1:temp1');
let cpu_s = null;
for (let s in sum.sensors) {
	if (s.id == 'hwmon:hwmon1:cpu_thermal:temp1') cpu_s = s;
}
assert(cpu_s != null && cpu_s.temp_c == 0.0 && cpu_s.valid == false && cpu_s.active == false);

// 3. Smooth linear curve interpolation + cooling hysteresis + min_hold + kickstart
let ctrl = { last_duty: null, last_written_duty: 0, last_change_ts: 0, band_idx: null, fail_streak: 0, crit_latched: false };
assert(core.eval_linear_raw(59, cfg.curve_points) == 160);
let d1 = core.compute_control(cfg, { peak_temp: 50.0 }, ctrl, 1000);
assert(d1.target_duty == 128 && d1.need_kickstart == true);
ctrl.last_written_duty = 128;

// Temperature rises to 68°C -> immediate step up to 192
let d2 = core.compute_control(cfg, { peak_temp: 68.0 }, ctrl, 1005);
assert(d2.target_duty == 192);
ctrl.last_written_duty = 192;

// Temperature dips slightly to 66°C (within hysteresis 4°C) -> holds 192!
let d3 = core.compute_control(cfg, { peak_temp: 66.0 }, ctrl, 1015);
assert(d3.target_duty == 192);

// Temperature drops to 60°C (> hysteresis 4°C) but min_hold 60s not elapsed -> holds 192 with hold_remaining > 0
let d4 = core.compute_control(cfg, { peak_temp: 60.0 }, ctrl, 1030);
assert(d4.target_duty == 192 && d4.hold_remaining == 35);

// After min_hold elapsed -> smoothly steps down
let d5 = core.compute_control(cfg, { peak_temp: 60.0 }, ctrl, 1070);
assert(d5.target_duty == 164 && d5.hold_remaining == 0);

// 4. Stepped curve mode hysteresis & min_hold
cfg.curve_mode = 'stepped';
let sctrl = { last_duty: null, last_written_duty: 64, last_change_ts: 0, band_idx: null, fail_streak: 0, crit_latched: false };
let s1 = core.compute_control(cfg, { peak_temp: 68.0 }, sctrl, 2000);
assert(s1.target_duty == 192 && s1.band_idx == 2);
let s2 = core.compute_control(cfg, { peak_temp: 65.0 }, sctrl, 2010);
assert(s2.target_duty == 192 && s2.band_idx == 2); // 65 > 68-4=64
let s3 = core.compute_control(cfg, { peak_temp: 63.0 }, sctrl, 2070);
assert(s3.target_duty == 128 && s3.band_idx == 1);

// 5. Critical guard overrides manual 0% stop!
cfg.mode = 'manual';
cfg.manual_duty = 0;
let c1 = core.compute_control(cfg, { peak_temp: 96.0 }, sctrl, 3000);
assert(c1.target_duty == 255 && c1.crit_active == true);
// Latches until cooled below 95 - 4 = 91°C
let c2 = core.compute_control(cfg, { peak_temp: 92.0 }, sctrl, 3010);
assert(c2.target_duty == 255 && c2.crit_active == true);
let c3 = core.compute_control(cfg, { peak_temp: 90.0 }, sctrl, 3020);
assert(c3.target_duty == 0 && c3.crit_active == false);

// 6. Sensor failure failsafe after fail_count misses
cfg.mode = 'auto';
let fctrl = { last_duty: 128, last_written_duty: 128, last_change_ts: 0, band_idx: 1, fail_streak: 0, crit_latched: false };
assert(core.compute_control(cfg, { peak_temp: null }, fctrl, 4000).fail_safe_active == false);
assert(core.compute_control(cfg, { peak_temp: null }, fctrl, 4005).fail_safe_active == false);
let f3 = core.compute_control(cfg, { peak_temp: null }, fctrl, 4010);
assert(f3.fail_safe_active == true && f3.target_duty == 255);

// 7. Config patch validation rejects invalid curves & out-of-range fields
let bad1 = core.validate_config_patch({ curve_points: [{t:60,d:128},{t:50,d:192}] }, core.default_config());
assert(bad1.ok == false);
let bad2 = core.validate_config_patch({ temp_crit: 70, curve_points: [{t:35,d:64},{t:85,d:255}] }, core.default_config());
assert(bad2.ok == false);
let good = core.validate_config_patch({ curve_mode: 'linear', hysteresis: 4, min_hold: 60 }, core.default_config());
assert(good.ok == true);

// 8. History ring buffer
core.append_history(1000, 65.0, 128, null, true);
core.append_history(1015, 68.0, 192, null, false);
let hist = core.read_history();
assert(length(hist) == 2 && hist[1][1] == 680 && hist[1][2] == 192);

// 9. Night Quiet schedule window & critical-temp override
let ncfg = core.default_config();
ncfg.night_quiet_enable = true;
ncfg.night_start = 23;
ncfg.night_end = 7;
ncfg.night_max_duty = 100;
assert(core.in_night_window(ncfg, 0, 23) == true);
assert(core.in_night_window(ncfg, 0, 3) == true);
assert(core.in_night_window(ncfg, 0, 7) == false);
assert(core.in_night_window(ncfg, 0, 14) == false);
let nctrl = { last_duty: null, last_written_duty: 64, last_change_ts: 0, band_idx: 0, fail_streak: 0, crit_latched: false };
let nres = core.compute_control(ncfg, { peak_temp: 75.0 }, nctrl, 2000, 2);
assert(nres.night_quiet_active == true && nres.target_duty == 100);
// Critical guard MUST override night quiet ceiling
let ncres = core.compute_control(ncfg, { peak_temp: 96.0 }, nctrl, 2010, 2);
assert(ncres.crit_active == true && ncres.target_duty == 255);

// 10. v1.2.0: PWM soft-ramp slew-rate limiting + EMA smoothing + modem_temp_offset + agg_mode=avg + custom selftest duty
let rcfg = core.default_config();
rcfg.ramp_step = 32;
rcfg.temp_ema_alpha = 50;
let rctrl = { last_duty: 128, last_written_duty: 128, last_change_ts: 1000, band_idx: null, fail_streak: 0, crit_latched: false, ema_temp: 50.0 };
// Transient spike 50 -> 86°C: EMA smooths to 68.0°C -> curve wants 192 -> ramp_step=32 limits output to 160!
let rr1 = core.compute_control(rcfg, { peak_temp: 86.0, raw_peak_temp: 86.0 }, rctrl, 1005);
assert(rr1.ema_temp == 68.0 && rr1.ramping == true && rr1.target_duty == 160);
rctrl.last_written_duty = 160;
// Next tick at 68°C -> finishes ramping smoothly to 192
let rr2 = core.compute_control(rcfg, { peak_temp: 68.0, raw_peak_temp: 68.0 }, rctrl, 1010);
assert(rr2.ramping == false && rr2.target_duty == 192);
rctrl.last_written_duty = 192;
// Critical temp 96°C MUST use raw_peak_temp and bypass EMA & ramp_step -> immediate 255!
let rr3 = core.compute_control(rcfg, { peak_temp: 70.0, raw_peak_temp: 96.0 }, rctrl, 1015);
assert(rr3.crit_active == true && rr3.target_duty == 255);

// Modem temp offset & agg_mode=avg
let mcfg = core.default_config();
mcfg.modem_temp_offset = -10;
mcfg.agg_mode = 'avg';
let msum = core.discover_and_read_sensors(mcfg, {}, 1000);
let mod_s = null;
for (let s in msum.sensors) {
	if (s.id == 'modem:5g') mod_s = s;
}
assert(mod_s != null && mod_s.temp_c == 44.5 && mod_s.effective_temp_c == 34.5 && msum.agg_mode == 'avg');
assert(msum.peak_temp < 68.0); // avg of (39, 63, 68, 34.5) = 51.1

// Custom spin-start selftest duty (20% = 51)
let st_low = core.request_selftest(5, 51);
assert(st_low.duty == 51 && st_low.duration == 5);

// Reject invalid v1.2.0 config patches
assert(core.validate_config_patch({ ramp_step: 999 }, core.default_config()).ok == false);
assert(core.validate_config_patch({ temp_ema_alpha: 150 }, core.default_config()).ok == false);
assert(core.validate_config_patch({ modem_temp_offset: -30 }, core.default_config()).ok == false);
assert(core.validate_config_patch({ agg_mode: 'bogus' }, core.default_config()).ok == false);
assert(core.validate_config_patch({ ramp_step: 24, temp_ema_alpha: 50, modem_temp_offset: -8, agg_mode: 'avg' }, core.default_config()).ok == true);

// 11. v1.3.0: Temporary Boost / Quiet countdown override (respects Critical Thermal Guard & auto-expires)
let ov_cfg = core.default_config();
let ov_ctrl = { last_duty: 128, last_written_duty: 128, last_change_ts: 1000, band_idx: null, fail_streak: 0, crit_latched: false, override_until: 0, override_duty: 255, override_label: '' };
let ov_set = core.set_temp_override(900, 255, '强冷 15m');
assert(ov_set.active == true && ov_set.duty == 255 && ov_set.duration == 900);
let ov_read = core.read_temp_override(ov_set.until - 300);
assert(ov_read != null && ov_read.expired == false && ov_read.remaining_sec == 300 && ov_read.label == '强冷 15m');
ov_ctrl.override_until = 2900;
ov_ctrl.override_duty = 80;
ov_ctrl.override_label = '静音 30m';
// Quiet override caps speed to 80 even at 70°C
let ov_q = core.compute_control(ov_cfg, { peak_temp: 70.0, raw_peak_temp: 70.0 }, ov_ctrl, 2000);
assert(ov_q.override_active == true && ov_q.mode_effective == 'override' && ov_q.target_duty == 80 && ov_q.override_remaining == 900);
// Critical overheat 96°C MUST STILL override Temporary Quiet and force 255!
let ov_crit = core.compute_control(ov_cfg, { peak_temp: 96.0, raw_peak_temp: 96.0 }, ov_ctrl, 2005);
assert(ov_crit.crit_active == true && ov_crit.target_duty == 255);
ov_ctrl.crit_latched = false;
// After override expires (ts >= override_until), seamlessly resumes auto curve without UCI writes!
let ov_exp = core.compute_control(ov_cfg, { peak_temp: 68.0, raw_peak_temp: 68.0 }, ov_ctrl, 2905);
assert(ov_exp.override_active == false && ov_exp.mode_effective == 'auto' && ov_exp.target_duty == 192);
core.clear_temp_override(true);
assert(core.read_temp_override() == null);

// 12. v1.4.0: Webhook alert config validation, FM350 channel reuse, 5-provider payload & 24h daily stats
assert(core.validate_config_patch({ webhook_type: 'bogus' }, core.default_config()).ok == false);
assert(core.validate_config_patch({ webhook_url: 'ftp://bad.example/hook' }, core.default_config()).ok == false);
assert(core.validate_config_patch({ webhook_url: 'https://example.com/has space' }, core.default_config()).ok == false);
let wh_good = core.validate_config_patch({
	webhook_enable: true,
	webhook_reuse_fm350: true,
	webhook_type: 'feishu',
	webhook_url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-demo',
	webhook_secret: 'tok_123'
}, core.default_config());
assert(wh_good.ok == true && wh_good.cfg.webhook_enable == true && wh_good.cfg.webhook_type == 'feishu');

// FM350 fallback reuse via mock UCI cursor when local URL is blank
let mock_uci = {
	get: function(pkg, sec, opt) {
		if (pkg == 'fm350' && sec == 'main') {
			if (opt == 'webhook_url') return 'https://api.day.app/demo';
			if (opt == 'webhook_type') return 'bark';
			if (opt == 'webhook_secret') return 'sec_fm';
		}
		return null;
	}
};
let reuse_cfg = core.default_config();
reuse_cfg.webhook_enable = true;
reuse_cfg.webhook_reuse_fm350 = true;
reuse_cfg.webhook_url = '';
let wh_resolved = core.resolve_webhook_cfg(reuse_cfg, mock_uci);
assert(wh_resolved.source == 'fm350' && wh_resolved.type == 'bark' && wh_resolved.url == 'https://api.day.app/demo');

// All 5 webhook provider payload shapes
assert(core.build_webhook_payload('feishu', '', 'fan_overheat', 'T', 'D').msg_type == 'text');
assert(core.build_webhook_payload('wecom', '', 'fan_overheat', 'T', 'D').msgtype == 'text');
assert(core.build_webhook_payload('telegram', '12345', 'fan_overheat', 'T', 'D').chat_id == '12345');
assert(core.build_webhook_payload('bark', '', 'fan_overheat', 'T', 'D').group == 'ZWRT-Fan');
assert(core.build_webhook_payload('custom', '', 'fan_stall', 'T', 'D').event == 'fan_stall');

// Mock send_webhook_alert (sys_root set -> deterministic mock, zero network)
let wh_miss = core.send_webhook_alert(core.default_config(), 'fan_test', 'T', 'D');
assert(wh_miss.ok == false);
let wh_sent = core.send_webhook_alert(reuse_cfg, 'fan_test', 'T', 'D', mock_uci);
assert(wh_sent.ok == true && wh_sent.mock == true && wh_sent.source == 'fm350' && wh_sent.type == 'bark');

// 24h Daily thermal stats: peak tracking, avg duty, edge-triggered crit/stall counters, midnight day rollover
let day1_ts = 1700000000;
let ds1 = core.update_daily_stats(day1_ts, 62.0, 'Wi-Fi 5G', 128, false, false, null, true);
assert(ds1.samples == 1 && ds1.peak_temp == 62.0 && ds1.peak_sensor == 'Wi-Fi 5G' && ds1.avg_duty_pct == 50);
let ds2 = core.update_daily_stats(day1_ts + 30, 74.5, 'CPU / SoC', 255, true, false, { crit_active: false, stall_detected: false }, true);
assert(ds2.samples == 2 && ds2.peak_temp == 74.5 && ds2.peak_sensor == 'CPU / SoC' && ds2.crit_events == 1);
// Sustained crit_active does NOT double-count
let ds3 = core.update_daily_stats(day1_ts + 60, 72.0, 'CPU / SoC', 255, true, true, { crit_active: true, stall_detected: false }, true);
assert(ds3.peak_temp == 74.5 && ds3.crit_events == 1 && ds3.stall_events == 1);
let ds_disk = core.read_daily_stats(day1_ts + 90);
assert(ds_disk.samples == 3 && ds_disk.peak_temp == 74.5 && ds_disk.stall_events == 1);
// Next calendar day (+86400s) rolls over cleanly
let ds_next = core.update_daily_stats(day1_ts + 86400, 48.0, 'Wi-Fi 2.4G', 64, false, false, null, true);
assert(ds_next.samples == 1 && ds_next.peak_temp == 48.0 && ds_next.crit_events == 0 && ds_next.stall_events == 0);

print('ucode core engine verified\n');
'''
            res = self.run_ucode(script, env_extra={
                "ZWRT_FAN_SYS_ROOT": sys_root.as_posix(),
                "ZWRT_FAN_RUN_DIR": run_tmp,
            })
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("ucode core engine verified", res.stdout)

    def test_v150_thermal_safety_min_spin_pwm_invert_and_webhooks(self):
        with tempfile.TemporaryDirectory() as sys_tmp, tempfile.TemporaryDirectory() as run_tmp:
            sys_root = Path(sys_tmp)
            write_lf(sys_root / "tmp/sysinfo/board_name", "generic,x86\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/name", "pwmfan\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/pwm1", "128\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/pwm1_enable", "1\n")
            # Duplicate hwmon names (two nvme drives) & duplicate thermal zones (two acpitz) + sub-zero winter temp (-15°C)
            write_lf(sys_root / "sys/class/hwmon/hwmon1/name", "nvme\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon1/temp1_input", "-15000\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon2/name", "nvme\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon2/temp1_input", "42000\n")
            write_lf(sys_root / "sys/class/thermal/thermal_zone0/type", "acpitz\n")
            write_lf(sys_root / "sys/class/thermal/thermal_zone0/temp", "38000\n")
            write_lf(sys_root / "sys/class/thermal/thermal_zone1/type", "acpitz\n")
            write_lf(sys_root / "sys/class/thermal/thermal_zone1/temp", "46000\n")
            # Zero-fork FM350 cache file with fresh leading epoch timestamp line + JSON
            write_lf(
                sys_root / "tmp/fm350.cache.status",
                f'{int(__import__("time").time())}\n{{"ok":true,"status":{{"temperature":{{"peak":53.5,"modem":49.0}}}}}}\n',
            )

            script = r'''
import * as core from 'zwrt_fan.core';
import { writefile } from 'fs';

// 1. Sub-zero winter temp (-15°C) is valid, 0.0°C and -45°C are rejected
let cfg = core.default_config();
let sum = core.discover_and_read_sensors(cfg, {}, 1000);
let ids = {};
let nvme_cold = null, modem_s = null;
for (let s in sum.sensors) {
	assert(!ids[s.id], 'duplicate sensor id: ' + s.id);
	ids[s.id] = s;
	if (s.id == 'hwmon:hwmon1:nvme:temp1') nvme_cold = s;
	if (s.id == 'modem:5g') modem_s = s;
}
assert(ids['hwmon:hwmon1:nvme:temp1'] && ids['hwmon:hwmon2:nvme:temp1'], 'duplicate hwmon names must have distinct indexed IDs');
assert(ids['tz:thermal_zone0:acpitz'] && ids['tz:thermal_zone1:acpitz'], 'duplicate tz names must have distinct indexed IDs');
assert(nvme_cold.temp_c == -15.0 && nvme_cold.valid == true && nvme_cold.active == true, 'sub-zero -15C must be valid');
assert(modem_s != null && modem_s.temp_c == 53.5, 'zero-fork fm350.cache.status must read peak=53.5, got ' + (modem_s ? modem_s.temp_c : 'null'));

// Legacy unindexed disabled_sensors entry still disables matching sensor
let lcfg = core.default_config();
lcfg.disabled_sensors = ['hwmon:nvme:temp1', 'tz:acpitz'];
let lsum = core.discover_and_read_sensors(lcfg, {}, 1000);
for (let s in lsum.sensors) {
	if (s.hw_name == 'nvme' || s.hw_name == 'acpitz')
		assert(s.enabled == false && s.active == false, 'legacy disabled_sensors must match ' + s.id);
}

// 2. RF-4: crit_latched holds 255 on transient null sensor read & crit_guard preempts low-duty selftest
let cctrl = { last_duty: 128, last_written_duty: 128, last_change_ts: 1000, band_idx: null, fail_streak: 0, crit_latched: false, selftest_until: 5000, selftest_duty: 51 };
let cr1 = core.compute_control(cfg, { peak_temp: 96.0, raw_peak_temp: 96.0 }, cctrl, 2000);
assert(cr1.crit_active == true && cr1.target_duty == 255 && cr1.mode_effective == 'crit_guard', 'crit_guard must preempt low-duty selftest');
assert(cctrl.crit_latched == true);
// Transient null read must NOT clear crit_latched
let cr2 = core.compute_control(cfg, { peak_temp: null, raw_peak_temp: null }, cctrl, 2005);
assert(cr2.crit_active == true && cr2.target_duty == 255 && cctrl.crit_latched == true, 'null read must keep crit_latched at 255');
// Valid cooled reading below temp_crit - hysteresis releases latch
let cr3 = core.compute_control(cfg, { peak_temp: 90.0, raw_peak_temp: 90.0 }, cctrl, 2010);
assert(cr3.crit_active == false && cctrl.crit_latched == false);

// 3. RF-4: need_kickstart from 0 bypasses ramp_step downward clamp
let kcfg = core.default_config();
kcfg.ramp_step = 16;
kcfg.kickstart_enable = true;
kcfg.kickstart_duty = 200;
let kctrl = { last_duty: 0, last_written_duty: 0, last_change_ts: 1000, band_idx: null, fail_streak: 0, crit_latched: false };
let kr = core.compute_control(kcfg, { peak_temp: 50.0, raw_peak_temp: 50.0 }, kctrl, 2000);
assert(kr.need_kickstart == true && kr.target_duty == 128 && kr.ramping == false, 'kickstart must bypass ramp_step clamp, got duty=' + kr.target_duty);

// 4. RF-4: min_spin_duty deadband hysteresis (auto mode only)
let mcfg = core.default_config();
mcfg.min_spin_duty = 80;
mcfg.hysteresis = 0;
mcfg.min_hold = 0;
mcfg.curve_points = [{ t: 30, d: 0 }, { t: 50, d: 60 }, { t: 70, d: 120 }, { t: 90, d: 255 }];
// Stopped (last_written_duty=0), target=60 (<80) -> holds 0
let ms1_ctrl = { last_duty: 0, last_written_duty: 0, last_change_ts: 0, band_idx: null, fail_streak: 0, crit_latched: false };
let ms1 = core.compute_control(mcfg, { peak_temp: 50.0, raw_peak_temp: 50.0 }, ms1_ctrl, 1000);
assert(ms1.target_duty == 0, 'stopped fan below min_spin_duty must stay 0, got ' + ms1.target_duty);
// Spinning (last_written_duty=100), target=60 (between 0.6*80=48 and 80) -> floors at 80
let ms2_ctrl = { last_duty: 100, last_written_duty: 100, last_change_ts: 0, band_idx: null, fail_streak: 0, crit_latched: false };
let ms2 = core.compute_control(mcfg, { peak_temp: 50.0, raw_peak_temp: 50.0 }, ms2_ctrl, 1005);
assert(ms2.target_duty == 80, 'spinning fan in deadband must floor at 80, got ' + ms2.target_duty);
// Spinning, target=30 (< 0.6*80=48) -> drops cleanly to 0
let ms3 = core.compute_control(mcfg, { peak_temp: 40.0, raw_peak_temp: 40.0 }, ms2_ctrl, 1010);
assert(ms3.target_duty == 0, 'spinning fan below 0.6*min_spin_duty must drop to 0, got ' + ms3.target_duty);
// Manual mode bypasses min_spin_duty (allows low-speed testing)
mcfg.mode = 'manual';
mcfg.manual_duty = 40;
let ms4 = core.compute_control(mcfg, { peak_temp: 50.0, raw_peak_temp: 50.0 }, ms1_ctrl, 1015);
assert(ms4.target_duty == 40, 'manual mode must bypass min_spin_duty');

// 5. pwm_invert writes 255-duty to hardware while keeping semantic actual_duty
let icfg = core.default_config();
icfg.pwm_invert = true;
let adapters = core.detect_adapters();
let act = core.select_adapter(icfg, adapters, core.board_info());
let iwr = core.write_adapter_duty(act, 64, icfg);
assert(iwr.ok == true && iwr.written_raw == 191 && iwr.actual_duty == 64 && iwr.readback_ok == true, 'pwm_invert must write 191 and readback semantic 64');

// 5b. Final-review Imp #8: night_max_duty < min_spin_duty must stop fan (0) instead of exceeding night cap
let ncfg = core.default_config();
ncfg.night_quiet_enable = true;
ncfg.night_start = 23;
ncfg.night_end = 7;
ncfg.night_max_duty = 60;
ncfg.min_spin_duty = 80;
ncfg.hysteresis = 0;
ncfg.min_hold = 0;
ncfg.curve_points = [{ t: 30, d: 0 }, { t: 50, d: 120 }, { t: 85, d: 255 }];
let nctrl = { last_duty: 100, last_written_duty: 100, last_change_ts: 0, band_idx: null, fail_streak: 0, crit_latched: false };
let nr = core.compute_control(ncfg, { peak_temp: 50.0, raw_peak_temp: 50.0 }, nctrl, 1000, 1);
assert(nr.night_quiet_active == true && nr.target_duty == 0, 'night_max_duty < min_spin_duty must stop fan (0), got ' + nr.target_duty);

// 5c. Final-review Crit #1: pure-ucode RFC 4231 HMAC-SHA256 + curl_cfg_esc CR/LF strip
assert(core.hmac_sha256_hex('Jefe', 'what do ya want for nothing?') == '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843', 'RFC 4231 HMAC-SHA256 mismatch');
assert(length(core.hmac_sha256_b64('1700000000\nmysecret', '')) == 44, 'Feishu base64 HMAC must be 44 chars');
assert(core.curl_cfg_esc('https://a.test/x\r\noutput = "/tmp/pwn"') == 'https://a.test/xoutput = \\"/tmp/pwn\\"', 'curl_cfg_esc must strip CR/LF');

// 5d. Final-review Imp #7: read_modem_temp_live rejects stale /tmp/fm350.cache.status timestamp
writefile(getenv('ZWRT_FAN_SYS_ROOT') + '/tmp/fm350.cache.status', '1000\n{"ok":true,"status":{"temperature":{"peak":99.0}}}\n');
let stale_m = core.read_modem_temp_live();
assert(stale_m.found == false, 'stale fm350.cache.status (ts=1000) must be ignored');
writefile(getenv('ZWRT_FAN_SYS_ROOT') + '/tmp/fm350.cache.status', sprintf('%d\n{"ok":true,"status":{"temperature":{"peak":46.5}}}\n', time()));
let fresh_m = core.read_modem_temp_live();
assert(fresh_m.found == true && fresh_m.temp_c == 46.5, 'fresh fm350.cache.status must be read');

// 6. RF-3: webhook_url/webhook_secret preserve-on-empty & explicit clear_* + status masking
let base_wh = core.default_config();
base_wh.webhook_url = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-xyz';
base_wh.webhook_secret = 'topsecret123';
let keep_wh = core.validate_config_patch({ webhook_url: '', webhook_secret: '', log_level: 2 }, base_wh);
assert(keep_wh.ok == true && keep_wh.cfg.webhook_url == base_wh.webhook_url && keep_wh.cfg.webhook_secret == 'topsecret123', 'empty submission must preserve stored URL and secret');
let clr_wh = core.validate_config_patch({ clear_webhook_url: true, clear_webhook_secret: true }, base_wh);
assert(clr_wh.ok == true && clr_wh.cfg.webhook_url == '' && clr_wh.cfg.webhook_secret == '', 'clear_* flags must clear stored URL and secret');

// Status masks webhook_url and preserves webhook_secret_set
let mock_uci = {
	get: function(pkg, sec, opt) {
		if (pkg == 'zwrt_fancontrol' && sec == 'main') {
			if (opt == 'webhook_url') return 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-xyz';
			if (opt == 'webhook_secret') return 'topsecret123';
		}
		return null;
	}
};
let bst = core.build_status(mock_uci);
assert(bst.config.webhook_url == '' && bst.config.webhook_url_set == true, 'status must mask webhook_url');
assert(bst.config.webhook_url_masked != '' && index(bst.config.webhook_url_masked, 'secret-token-xyz') < 0, 'masked URL must not expose token');
assert(bst.config.webhook_secret == '' && bst.config.webhook_secret_set == true, 'status must preserve webhook_secret_set');

print('v150_engine_ok\n');
'''
            res = self.run_ucode(script, env_extra={
                "ZWRT_FAN_SYS_ROOT": sys_root.as_posix(),
                "ZWRT_FAN_RUN_DIR": run_tmp,
            })
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("v150_engine_ok", res.stdout)

    def test_ap3000m_16g_softpwm_and_x86_tach_and_pwmchip_adapters(self):
        with tempfile.TemporaryDirectory() as sys_tmp, tempfile.TemporaryDirectory() as run_tmp:
            sys_root = Path(sys_tmp)
            # AP3000M 16GB prefers /sys/kernel/duty_cycle even when hwmon pwmfan exists, and emits dual-driver warning
            write_lf(sys_root / "tmp/sysinfo/board_name", "airpi,ap3000m\n")
            write_lf(sys_root / "sys/block/mmcblk0/size", "30535680\n")
            write_lf(sys_root / "sys/kernel/duty_cycle", "64\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/name", "nct6775\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/pwm1", "100\n")
            write_lf(sys_root / "sys/class/hwmon/hwmon0/fan1_input", "1420\n")
            write_lf(sys_root / "sys/class/pwm/pwmchip0/pwm0/period", "50000\n")
            write_lf(sys_root / "sys/class/pwm/pwmchip0/pwm0/duty_cycle", "25000\n")
            write_lf(sys_root / "sys/class/pwm/pwmchip0/pwm0/enable", "0\n")

            script = r'''
import * as core from 'zwrt_fan.core';

let cfg = core.default_config();
let binfo = core.board_info();
assert(binfo.is_ap3000m_16g == true);
let adapters = core.detect_adapters();
let active = core.select_adapter(cfg, adapters, binfo);
assert(active.type == 'softpwm' && active.path == '/sys/kernel/duty_cycle');

let warns = core.detect_driver_warnings(adapters, active);
assert(length(warns) >= 1); // dual-driver conflict warning

// Explicit hwmon with real RPM tach
cfg.driver = 'hwmon';
let hw = core.select_adapter(cfg, adapters, binfo);
assert(hw.type == 'hwmon' && hw.rpm_path == '/sys/class/hwmon/hwmon0/fan1_input');
let hst = core.read_adapter_state(hw);
assert(hst.rpm == 1420 && hst.duty == 100);

// Explicit pwmchip period-scaled write/readback
cfg.driver = 'pwmchip';
let pc = core.select_adapter(cfg, adapters, binfo);
assert(pc.type == 'pwmchip' && pc.max_raw == 50000);
let pwr = core.write_adapter_duty(pc, 128);
assert(pwr.ok == true && pwr.readback_ok == true && pwr.actual_duty == 128);

print('multi-backend adapters verified\n');
'''
            res = self.run_ucode(script, env_extra={
                "ZWRT_FAN_SYS_ROOT": sys_root.as_posix(),
                "ZWRT_FAN_RUN_DIR": run_tmp,
            })
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertIn("multi-backend adapters verified", res.stdout)

    def test_ucode_scripts_syntax_and_rpc_contract(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            core_src = (PKG / "root/usr/share/ucode/zwrt_fan/core.uc").read_text(encoding="utf-8")
            core_src = re.sub(r"^import \{ cursor \} from 'uci';$", "", core_src, flags=re.M)
            write_lf(root / "lib/zwrt_fan/core.uc", core_src)

            for script_rel in (
                "root/usr/bin/zwrt-fand",
                "root/usr/bin/zwrt-fanctl",
                "root/usr/share/rpcd/ucode/zwrt-fancontrol.uc",
            ):
                cmd = [UCODE, "-c", "-L", f"{root / 'lib'}/*.uc"]
                if UCODE_LIB_DIR:
                    cmd += ["-L", f"{UCODE_LIB_DIR}/*.so"]
                cmd += ["-o", "/dev/null", str(PKG / script_rel)]
                res = subprocess.run(cmd, text=True, capture_output=True)
                self.assertEqual(res.returncode, 0, f"{script_rel}: {res.stderr}")


if __name__ == "__main__":
    unittest.main()
