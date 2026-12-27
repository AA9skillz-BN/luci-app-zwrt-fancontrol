'use strict';
// SPDX-License-Identifier: MIT
// ZWRT Universal Fan Control Core Engine (pure ucode)
//
// Shared by zwrt-fand (daemon), zwrt-fanctl (CLI), and rpcd zwrt-fancontrol.uc.
// Hardware-agnostic across hwmon PWM, thermal cooling_device, sysfs pwmchip,
// and optional GPIO soft-PWM (kmod-airpi-gpio-fan).

import {
	readfile, writefile, open, lsdir, stat, access, unlink, rename, mkdir, popen
} from 'fs';
import { cursor } from 'uci';

export const VERSION = '1.5.0';
export const CONFIG_PKG = 'zwrt_fancontrol';
export const CONFIG_SEC = 'main';

export const PRESETS = {
	silent: {
		id: 'silent',
		name: '极致静音',
		desc: '低负载低温降噪，适合夜间或桌面摆放',
		curve_mode: 'linear',
		curve_points: [
			{ t: 45, d: 0 },
			{ t: 58, d: 80 },
			{ t: 74, d: 165 },
			{ t: 88, d: 255 }
		],
		hysteresis: 5,
		min_hold: 90,
		kickstart_enable: true
	},
	balanced: {
		id: 'balanced',
		name: 'ZWRT 均衡',
		desc: '推荐 · 继承 AP3000M 实测 68°C 防抖基准，静音与散热均衡',
		curve_mode: 'linear',
		curve_points: [
			{ t: 35, d: 64 },
			{ t: 50, d: 128 },
			{ t: 68, d: 192 },
			{ t: 85, d: 255 }
		],
		hysteresis: 4,
		min_hold: 60,
		kickstart_enable: true
	},
	performance: {
		id: 'performance',
		name: '强冷性能',
		desc: '提前提升风速，适合 5G 高负载或高温机柜环境',
		curve_mode: 'linear',
		curve_points: [
			{ t: 35, d: 96 },
			{ t: 48, d: 160 },
			{ t: 62, d: 215 },
			{ t: 76, d: 255 }
		],
		hysteresis: 3,
		min_hold: 30,
		kickstart_enable: true
	}
};

export function sys_root() {
	let r = getenv('ZWRT_FAN_SYS_ROOT');
	if (!r || r == '/')
		return '';
	return replace(r, /\/+$/, '');
}

export function run_dir() {
	let d = getenv('ZWRT_FAN_RUN_DIR');
	return (d && length(d) > 0) ? replace(d, /\/+$/, '') : '/tmp/zwrt-fan';
}

export function ensure_run_dir() {
	let d = run_dir();
	if (!stat(d))
		mkdir(d, 493 /* 0755 */);
	return d;
}

export function sys_path(p) {
	return sys_root() + p;
}

export function clamp(val, lo, hi) {
	if (val < lo)
		return lo;
	if (val > hi)
		return hi;
	return val;
}

export function round_int(v) {
	if (v == null)
		return 0;
	return v >= 0 ? int(v + 0.5) : int(v - 0.5);
}

export function duty_to_pct(duty) {
	if (duty == null)
		return null;
	return clamp(int((int(duty) * 100 + 127) / 255), 0, 100);
}

export function pct_to_duty(pct) {
	return clamp(int((int(pct) * 255 + 50) / 100), 0, 255);
}

export function parse_int(v, fallback) {
	if (type(v) == 'int')
		return v;
	if (type(v) == 'double') {
		if (v != v)
			return fallback;
		return int(v);
	}
	if (type(v) == 'string') {
		let s = trim(v);
		if (match(s, /^-?\d+$/))
			return int(s);
	}
	return fallback;
}

export function parse_num(v, fallback) {
	if (type(v) == 'int' || type(v) == 'double') {
		if (v != v)
			return fallback;
		return v + 0.0;
	}
	if (type(v) == 'string') {
		let s = trim(v);
		if (match(s, /^-?\d+(\.\d+)?$/))
			return (+s);
	}
	return fallback;
}

export function parse_bool(v, fallback) {
	if (type(v) == 'bool')
		return v;
	if (type(v) == 'int')
		return v != 0;
	if (type(v) == 'string') {
		let s = lc(trim(v));
		if (s == '1' || s == 'true' || s == 'yes' || s == 'on')
			return true;
		if (s == '0' || s == 'false' || s == 'no' || s == 'off')
			return false;
	}
	return fallback;
}

function read_trim(path) {
	let raw = readfile(path);
	if (raw == null)
		return null;
	return trim(replace(raw, "\x00", ""));
}

function atomic_write(path, content) {
	ensure_run_dir();
	let tmp = path + '.tmp';
	if (writefile(tmp, content) == null)
		return false;
	if (rename(tmp, path) != true) {
		unlink(tmp);
		return writefile(path, content) != null;
	}
	return true;
}

function parse_json_safe(raw, fallback) {
	if (!raw || length(trim(raw)) == 0)
		return fallback;
	try {
		return json(raw);
	} catch (e) {
		return fallback;
	}
}

function clone_points(pts) {
	let out = [];
	for (let p in pts)
		push(out, { t: int(p.t), d: int(p.d) });
	return out;
}

export function parse_curve_points(raw) {
	let pts = [];
	if (type(raw) == 'array') {
		for (let item in raw) {
			if (type(item) != 'object')
				return null;
			let t = parse_int(item.t, null);
			let d = parse_int(item.d, null);
			if (t == null || d == null)
				return null;
			push(pts, { t, d });
		}
	} else if (type(raw) == 'string') {
		let tokens = split(replace(trim(raw), /\s+/g, ' '), ' ');
		for (let tok in tokens) {
			if (!tok)
				continue;
			let m = match(tok, /^(\d+):(\d+)$/);
			if (!m)
				return null;
			push(pts, { t: int(m[1]), d: int(m[2]) });
		}
	} else {
		return null;
	}
	if (length(pts) < 2 || length(pts) > 6)
		return null;
	for (let i = 0; i < length(pts); i++) {
		let p = pts[i];
		if (p.t < 0 || p.t > 120 || p.d < 0 || p.d > 255)
			return null;
		if (i > 0) {
			if (p.t <= pts[i - 1].t)
				return null;
			if (p.d < pts[i - 1].d)
				return null;
		}
	}
	return pts;
}

export function format_curve_points(pts) {
	let parts = [];
	for (let p in pts)
		push(parts, sprintf('%d:%d', int(p.t), int(p.d)));
	return join(' ', parts);
}

export function default_config() {
	return {
		enabled: true,
		mode: 'auto',
		manual_duty: 128,
		curve_mode: 'linear',
		preset: 'balanced',
		curve_points: clone_points(PRESETS.balanced.curve_points),
		driver: 'auto',
		driver_path: '',
		fan_gpio: 540,
		fan_freq: 15000,
		pwm_invert: false,
		min_spin_duty: 0,
		poll_interval: 5,
		hysteresis: 4,
		min_hold: 60,
		ramp_step: 0,
		temp_ema_alpha: 0,
		kickstart_enable: true,
		kickstart_duty: 200,
		kickstart_sec: 2,
		temp_crit: 95,
		crit_guard: true,
		fail_duty: 255,
		fail_count: 3,
		stop_duty: 64,
		agg_mode: 'max',
		modem_enable: true,
		modem_temp_offset: 0,
		slow_interval: 30,
		disabled_sensors: [],
		night_quiet_enable: false,
		night_start: 23,
		night_end: 7,
		night_max_duty: 128,
		webhook_enable: false,
		webhook_reuse_fm350: true,
		webhook_type: 'custom',
		webhook_url: '',
		webhook_secret: '',
		log_level: 1,
		curve_warning: null
	};
}

function parse_disabled_sensors(raw) {
	let out = [];
	let seen = {};
	let list = type(raw) == 'array' ? raw : (type(raw) == 'string' ? split(replace(trim(raw), /\s+/g, ' '), ' ') : []);
	for (let item in list) {
		let s = trim('' + (item ?? ''));
		if (length(s) > 0 && length(s) <= 96 && match(s, /^[A-Za-z0-9._:-]+$/) && !seen[s]) {
			seen[s] = true;
			push(out, s);
		}
	}
	return out;
}

function is_valid_webhook_url(u) {
	if (type(u) != 'string' || length(u) < 10 || length(u) > 512)
		return false;
	if (substr(u, 0, 7) != 'http://' && substr(u, 0, 8) != 'https://')
		return false;
	if (index(u, ' ') >= 0 || index(u, '\t') >= 0 || index(u, '\r') >= 0 || index(u, '\n') >= 0)
		return false;
	return true;
}

function has_crlf(s) {
	return index(s, '\n') >= 0 || index(s, '\r') >= 0;
}

export function mask_webhook_url(u) {
	if (type(u) != 'string' || length(u) == 0)
		return '';
	let scheme_end = index(u, '://');
	if (scheme_end < 0)
		return '****';
	let rest = substr(u, scheme_end + 3);
	let q = index(rest, '?');
	let has_q = q >= 0;
	let path_part = has_q ? substr(rest, 0, q) : rest;
	let slash = index(path_part, '/');
	if (slash < 0)
		return substr(u, 0, scheme_end + 3) + path_part + (has_q ? '?****' : '');
	let host = substr(path_part, 0, slash);
	let p = substr(path_part, slash);
	let segs = split(p, '/');
	let masked_segs = [];
	for (let i = 0; i < length(segs); i++) {
		if (i == length(segs) - 1 && length(segs[i]) > 0)
			push(masked_segs, '****');
		else
			push(masked_segs, segs[i]);
	}
	return substr(u, 0, scheme_end + 3) + host + join('/', masked_segs) + (has_q ? '?****' : '');
}

export function load_config(c_override) {
	let cfg = default_config();
	let c = c_override;
	if (!c) {
		try {
			c = cursor();
		} catch (e) {
			return cfg;
		}
	}
	let get = function(k) {
		try {
			return c.get(CONFIG_PKG, CONFIG_SEC, k);
		} catch (e) {
			return null;
		}
	};

	cfg.enabled = parse_bool(get('enabled'), cfg.enabled);
	let mode = get('mode');
	if (mode == 'auto' || mode == 'manual')
		cfg.mode = mode;
	cfg.manual_duty = clamp(parse_int(get('manual_duty'), cfg.manual_duty), 0, 255);

	let cm = get('curve_mode');
	if (cm == 'linear' || cm == 'stepped')
		cfg.curve_mode = cm;

	let preset = get('preset');
	if (preset == 'silent' || preset == 'balanced' || preset == 'performance' || preset == 'custom')
		cfg.preset = preset;

	let cp_raw = get('curve_points');
	if (cp_raw != null && length(trim('' + cp_raw)) > 0) {
		let parsed = parse_curve_points('' + cp_raw);
		if (parsed) {
			cfg.curve_points = parsed;
		} else {
			cfg.curve_warning = '温控曲线参数不合法（温度需严格递增、占空比单调不降），已自动回退 ZWRT 均衡曲线';
			cfg.curve_points = clone_points(PRESETS.balanced.curve_points);
		}
	} else {
		let tl = parse_int(get('temp_low'), null);
		let tm = parse_int(get('temp_mid'), null);
		let th = parse_int(get('temp_high'), null);
		let di = parse_int(get('duty_idle'), null);
		let dl = parse_int(get('duty_low'), null);
		let dm = parse_int(get('duty_mid'), null);
		let dh = parse_int(get('duty_high'), null);
		if (tl != null && tm != null && th != null && di != null && dl != null && dm != null && dh != null) {
			let t0 = tl > 15 ? (tl - 15) : (tl > 1 ? tl - 1 : 0);
			let built = parse_curve_points([
				{ t: t0, d: di },
				{ t: tl, d: dl },
				{ t: tm, d: dm },
				{ t: th, d: dh }
			]);
			if (built)
				cfg.curve_points = built;
		}
	}

	let drv = get('driver');
	if (drv == 'auto' || drv == 'hwmon' || drv == 'cooling' || drv == 'pwmchip' || drv == 'softpwm')
		cfg.driver = drv;
	let dp = trim('' + (get('driver_path') ?? ''));
	if (length(dp) == 0 || (length(dp) <= 160 && match(dp, /^\/sys\/[A-Za-z0-9._\/:-]+$/)))
		cfg.driver_path = dp;

	cfg.fan_gpio = clamp(parse_int(get('fan_gpio'), cfg.fan_gpio), 0, 2048);
	cfg.fan_freq = clamp(parse_int(get('fan_freq'), cfg.fan_freq), 256, 100000);
	cfg.pwm_invert = parse_bool(get('pwm_invert'), cfg.pwm_invert);
	cfg.min_spin_duty = clamp(parse_int(get('min_spin_duty'), cfg.min_spin_duty), 0, 200);
	cfg.poll_interval = clamp(parse_int(get('poll_interval'), cfg.poll_interval), 2, 60);
	cfg.hysteresis = clamp(parse_int(get('hysteresis'), cfg.hysteresis), 0, 20);
	cfg.min_hold = clamp(parse_int(get('min_hold'), cfg.min_hold), 0, 600);
	cfg.ramp_step = clamp(parse_int(get('ramp_step'), cfg.ramp_step), 0, 128);
	cfg.temp_ema_alpha = clamp(parse_int(get('temp_ema_alpha'), cfg.temp_ema_alpha), 0, 100);
	cfg.kickstart_enable = parse_bool(get('kickstart_enable'), cfg.kickstart_enable);
	cfg.kickstart_duty = clamp(parse_int(get('kickstart_duty'), cfg.kickstart_duty), 64, 255);
	cfg.kickstart_sec = clamp(parse_int(get('kickstart_sec'), cfg.kickstart_sec), 1, 10);
	cfg.temp_crit = clamp(parse_int(get('temp_crit'), cfg.temp_crit), 60, 120);
	cfg.crit_guard = parse_bool(get('crit_guard'), cfg.crit_guard);
	cfg.fail_duty = clamp(parse_int(get('fail_duty'), cfg.fail_duty), 0, 255);
	cfg.fail_count = clamp(parse_int(get('fail_count'), cfg.fail_count), 1, 20);
	cfg.stop_duty = clamp(parse_int(get('stop_duty'), cfg.stop_duty), 0, 255);
	let agg = get('agg_mode');
	if (agg == 'max' || agg == 'avg')
		cfg.agg_mode = agg;
	cfg.modem_enable = parse_bool(get('modem_enable'), cfg.modem_enable);
	cfg.modem_temp_offset = clamp(parse_int(get('modem_temp_offset'), cfg.modem_temp_offset), -15, 15);
	cfg.slow_interval = clamp(parse_int(get('slow_interval'), cfg.slow_interval), 10, 300);
	cfg.disabled_sensors = parse_disabled_sensors(get('disabled_sensors'));
	cfg.night_quiet_enable = parse_bool(get('night_quiet_enable'), cfg.night_quiet_enable);
	cfg.night_start = clamp(parse_int(get('night_start'), cfg.night_start), 0, 23);
	cfg.night_end = clamp(parse_int(get('night_end'), cfg.night_end), 0, 23);
	cfg.night_max_duty = clamp(parse_int(get('night_max_duty'), cfg.night_max_duty), 0, 255);
	cfg.webhook_enable = parse_bool(get('webhook_enable'), cfg.webhook_enable);
	cfg.webhook_reuse_fm350 = parse_bool(get('webhook_reuse_fm350'), cfg.webhook_reuse_fm350);
	let wt = get('webhook_type');
	if (wt == 'custom' || wt == 'feishu' || wt == 'wecom' || wt == 'telegram' || wt == 'bark')
		cfg.webhook_type = wt;
	let wu = trim('' + (get('webhook_url') ?? ''));
	if (length(wu) == 0 || is_valid_webhook_url(wu))
		cfg.webhook_url = wu;
	let ws = trim('' + (get('webhook_secret') ?? ''));
	if (length(ws) <= 256 && !has_crlf(ws))
		cfg.webhook_secret = ws;
	cfg.log_level = clamp(parse_int(get('log_level'), cfg.log_level), 0, 3);
	return cfg;
}

export function validate_config_patch(patch, base) {
	let cfg = {};
	for (let k in base)
		cfg[k] = k == 'curve_points' ? clone_points(base[k]) : (k == 'disabled_sensors' ? slice(base[k], 0) : base[k]);
	cfg.curve_warning = null;

	if (type(patch) != 'object')
		return { ok: false, error: '配置对象格式无效' };

	if ('enabled' in patch)
		cfg.enabled = parse_bool(patch.enabled, cfg.enabled);

	if ('mode' in patch) {
		if (patch.mode != 'auto' && patch.mode != 'manual')
			return { ok: false, error: '运行模式仅支持 auto 或 manual' };
		cfg.mode = patch.mode;
	}

	if ('manual_duty' in patch) {
		let md = parse_int(patch.manual_duty, null);
		if (md == null || md < 0 || md > 255)
			return { ok: false, error: '手动占空比须在 0..255 之间' };
		cfg.manual_duty = md;
	}

	if ('curve_mode' in patch) {
		if (patch.curve_mode != 'linear' && patch.curve_mode != 'stepped')
			return { ok: false, error: '曲线模式仅支持 linear 或 stepped' };
		cfg.curve_mode = patch.curve_mode;
	}

	if ('preset' in patch) {
		if (patch.preset != 'silent' && patch.preset != 'balanced' && patch.preset != 'performance' && patch.preset != 'custom')
			return { ok: false, error: '未知预设名称' };
		cfg.preset = patch.preset;
	}

	if ('curve_points' in patch) {
		let pts = parse_curve_points(patch.curve_points);
		if (!pts)
			return { ok: false, error: '温控曲线无效：需 2~6 个控制点，温度(0..120°C)严格递增且占空比(0..255)单调不降' };
		cfg.curve_points = pts;
	}

	if ('driver' in patch) {
		if (patch.driver != 'auto' && patch.driver != 'hwmon' && patch.driver != 'cooling' && patch.driver != 'pwmchip' && patch.driver != 'softpwm')
			return { ok: false, error: '驱动类型不受支持' };
		cfg.driver = patch.driver;
	}

	if ('driver_path' in patch) {
		let dp = trim('' + (patch.driver_path ?? ''));
		if (length(dp) > 0 && (length(dp) > 160 || !match(dp, /^\/sys\/[A-Za-z0-9._\/:-]+$/)))
			return { ok: false, error: '驱动路径必须为有效的 /sys/... 路径或留空' };
		cfg.driver_path = dp;
	}

	let int_rules = [
		[ 'fan_gpio', 0, 2048, 'GPIO 编号' ],
		[ 'fan_freq', 256, 100000, '软 PWM 周期(μs)' ],
		[ 'min_spin_duty', 0, 200, '最低起转占空比(PWM)' ],
		[ 'poll_interval', 2, 60, '采样周期(秒)' ],
		[ 'hysteresis', 0, 20, '防抖迟滞(°C)' ],
		[ 'min_hold', 0, 600, '最小保持时间(秒)' ],
		[ 'ramp_step', 0, 128, 'PWM 斜坡缓变步长' ],
		[ 'temp_ema_alpha', 0, 100, '温度 EMA 平滑系数(%)' ],
		[ 'kickstart_duty', 64, 255, '启动脉冲占空比' ],
		[ 'kickstart_sec', 1, 10, '启动脉冲时长(秒)' ],
		[ 'temp_crit', 60, 120, '高温守护阈值(°C)' ],
		[ 'fail_duty', 0, 255, '失效兜底占空比' ],
		[ 'fail_count', 1, 20, '连续失效计数' ],
		[ 'stop_duty', 0, 255, '停机保底占空比' ],
		[ 'modem_temp_offset', -15, 15, '5G 模组温度偏置(°C)' ],
		[ 'slow_interval', 10, 300, '外部模组采样周期(秒)' ],
		[ 'night_start', 0, 23, '夜间静音开始小时' ],
		[ 'night_end', 0, 23, '夜间静音结束小时' ],
		[ 'night_max_duty', 0, 255, '夜间最高占空比' ],
		[ 'log_level', 0, 3, '日志等级' ]
	];
	for (let rule in int_rules) {
		let k = rule[0];
		if (k in patch) {
			let v = parse_int(patch[k], null);
			if (v == null || v < rule[1] || v > rule[2])
				return { ok: false, error: sprintf('%s 超出允许范围 (%d..%d)', rule[3], rule[1], rule[2]) };
			cfg[k] = v;
		}
	}

	for (let bk in [ 'pwm_invert', 'kickstart_enable', 'crit_guard', 'modem_enable', 'night_quiet_enable', 'webhook_enable', 'webhook_reuse_fm350' ]) {
		if (bk in patch)
			cfg[bk] = parse_bool(patch[bk], cfg[bk]);
	}

	if ('webhook_type' in patch) {
		let wt = trim('' + (patch.webhook_type ?? ''));
		if (wt != 'custom' && wt != 'feishu' && wt != 'wecom' && wt != 'telegram' && wt != 'bark')
			return { ok: false, error: '不支持的 Webhook 平台类型（仅支持 custom / feishu / wecom / telegram / bark）' };
		cfg.webhook_type = wt;
	}

	if (parse_bool(patch.clear_webhook_url, false)) {
		cfg.webhook_url = '';
	} else if ('webhook_url' in patch) {
		let wu = trim('' + (patch.webhook_url ?? ''));
		if (length(wu) > 0) {
			if (!is_valid_webhook_url(wu))
				return { ok: false, error: 'Webhook URL 须以 http:// 或 https:// 开头且不含空白字符' };
			cfg.webhook_url = wu;
		}
	}

	if (parse_bool(patch.clear_webhook_secret, false)) {
		cfg.webhook_secret = '';
	} else if ('webhook_secret' in patch) {
		let ws = trim('' + (patch.webhook_secret ?? ''));
		if (length(ws) > 0) {
			if (length(ws) > 256 || has_crlf(ws))
				return { ok: false, error: 'Webhook 密钥长度不能超过 256 且不能包含换行符' };
			cfg.webhook_secret = ws;
		}
	}

	if ('agg_mode' in patch) {
		if (patch.agg_mode != 'max' && patch.agg_mode != 'avg')
			return { ok: false, error: '传感器聚合模式仅支持 max 或 avg' };
		cfg.agg_mode = patch.agg_mode;
	}

	if ('disabled_sensors' in patch)
		cfg.disabled_sensors = parse_disabled_sensors(patch.disabled_sensors);

	let top_temp = cfg.curve_points[length(cfg.curve_points) - 1].t;
	if (cfg.temp_crit < top_temp)
		return { ok: false, error: sprintf('高温守护阈值 (%d°C) 不应低于曲线最高温控点 (%d°C)', cfg.temp_crit, top_temp) };

	return { ok: true, cfg };
}

export function save_config(cfg, c_override) {
	let c = c_override || cursor();
	if (!c.get(CONFIG_PKG, CONFIG_SEC))
		c.set(CONFIG_PKG, CONFIG_SEC, 'fan');

	c.set(CONFIG_PKG, CONFIG_SEC, 'enabled', cfg.enabled ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'mode', cfg.mode);
	c.set(CONFIG_PKG, CONFIG_SEC, 'manual_duty', '' + int(cfg.manual_duty));
	c.set(CONFIG_PKG, CONFIG_SEC, 'curve_mode', cfg.curve_mode);
	c.set(CONFIG_PKG, CONFIG_SEC, 'preset', cfg.preset);
	c.set(CONFIG_PKG, CONFIG_SEC, 'curve_points', format_curve_points(cfg.curve_points));

	// Mirror legacy stepped keys for compatibility
	let pts = cfg.curve_points;
	let n = length(pts);
	if (n >= 4) {
		c.set(CONFIG_PKG, CONFIG_SEC, 'duty_idle', '' + pts[0].d);
		c.set(CONFIG_PKG, CONFIG_SEC, 'temp_low', '' + pts[1].t);
		c.set(CONFIG_PKG, CONFIG_SEC, 'duty_low', '' + pts[1].d);
		c.set(CONFIG_PKG, CONFIG_SEC, 'temp_mid', '' + pts[2].t);
		c.set(CONFIG_PKG, CONFIG_SEC, 'duty_mid', '' + pts[2].d);
		c.set(CONFIG_PKG, CONFIG_SEC, 'temp_high', '' + pts[n - 1].t);
		c.set(CONFIG_PKG, CONFIG_SEC, 'duty_high', '' + pts[n - 1].d);
	}

	c.set(CONFIG_PKG, CONFIG_SEC, 'driver', cfg.driver);
	c.set(CONFIG_PKG, CONFIG_SEC, 'driver_path', cfg.driver_path || '');
	c.set(CONFIG_PKG, CONFIG_SEC, 'fan_gpio', '' + int(cfg.fan_gpio));
	c.set(CONFIG_PKG, CONFIG_SEC, 'fan_freq', '' + int(cfg.fan_freq));
	c.set(CONFIG_PKG, CONFIG_SEC, 'pwm_invert', cfg.pwm_invert ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'min_spin_duty', '' + int(cfg.min_spin_duty || 0));
	c.set(CONFIG_PKG, CONFIG_SEC, 'poll_interval', '' + int(cfg.poll_interval));
	c.set(CONFIG_PKG, CONFIG_SEC, 'hysteresis', '' + int(cfg.hysteresis));
	c.set(CONFIG_PKG, CONFIG_SEC, 'min_hold', '' + int(cfg.min_hold));
	c.set(CONFIG_PKG, CONFIG_SEC, 'ramp_step', '' + int(cfg.ramp_step || 0));
	c.set(CONFIG_PKG, CONFIG_SEC, 'temp_ema_alpha', '' + int(cfg.temp_ema_alpha || 0));
	c.set(CONFIG_PKG, CONFIG_SEC, 'kickstart_enable', cfg.kickstart_enable ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'kickstart_duty', '' + int(cfg.kickstart_duty));
	c.set(CONFIG_PKG, CONFIG_SEC, 'kickstart_sec', '' + int(cfg.kickstart_sec));
	c.set(CONFIG_PKG, CONFIG_SEC, 'temp_crit', '' + int(cfg.temp_crit));
	c.set(CONFIG_PKG, CONFIG_SEC, 'crit_guard', cfg.crit_guard ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'fail_duty', '' + int(cfg.fail_duty));
	c.set(CONFIG_PKG, CONFIG_SEC, 'fail_count', '' + int(cfg.fail_count));
	c.set(CONFIG_PKG, CONFIG_SEC, 'stop_duty', '' + int(cfg.stop_duty));
	c.set(CONFIG_PKG, CONFIG_SEC, 'agg_mode', cfg.agg_mode || 'max');
	c.set(CONFIG_PKG, CONFIG_SEC, 'modem_enable', cfg.modem_enable ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'modem_temp_offset', '' + int(cfg.modem_temp_offset || 0));
	c.set(CONFIG_PKG, CONFIG_SEC, 'slow_interval', '' + int(cfg.slow_interval));
	c.set(CONFIG_PKG, CONFIG_SEC, 'disabled_sensors', join(' ', cfg.disabled_sensors || []));
	c.set(CONFIG_PKG, CONFIG_SEC, 'night_quiet_enable', cfg.night_quiet_enable ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'night_start', '' + int(cfg.night_start));
	c.set(CONFIG_PKG, CONFIG_SEC, 'night_end', '' + int(cfg.night_end));
	c.set(CONFIG_PKG, CONFIG_SEC, 'night_max_duty', '' + int(cfg.night_max_duty));
	c.set(CONFIG_PKG, CONFIG_SEC, 'webhook_enable', cfg.webhook_enable ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'webhook_reuse_fm350', cfg.webhook_reuse_fm350 ? '1' : '0');
	c.set(CONFIG_PKG, CONFIG_SEC, 'webhook_type', cfg.webhook_type || 'custom');
	c.set(CONFIG_PKG, CONFIG_SEC, 'webhook_url', cfg.webhook_url || '');
	c.set(CONFIG_PKG, CONFIG_SEC, 'webhook_secret', cfg.webhook_secret || '');
	c.set(CONFIG_PKG, CONFIG_SEC, 'log_level', '' + int(cfg.log_level));
	c.commit(CONFIG_PKG);
	return true;
}

export function signal_daemon_wake() {
	ensure_run_dir();
	let seq_path = run_dir() + '/cmd.seq';
	let prev = parse_int(read_trim(seq_path), 0);
	atomic_write(seq_path, sprintf('%d\n', prev + 1));
	return prev + 1;
}

export function read_cmd_seq() {
	return parse_int(read_trim(run_dir() + '/cmd.seq'), 0);
}

export function board_info() {
	let board = read_trim(sys_path('/tmp/sysinfo/board_name')) || 'generic';
	let model = read_trim(sys_path('/tmp/sysinfo/model')) || read_trim(sys_path('/proc/device-tree/model')) || board;
	let sectors = parse_int(read_trim(sys_path('/sys/block/mmcblk0/size')), 0);
	let is_ap3000m = (board == 'airpi,ap3000m');
	let is_ap3000m_16g = is_ap3000m && sectors > 25000000;
	return {
		board_name: board,
		model: model,
		emmc_sectors: sectors,
		is_ap3000m: is_ap3000m,
		is_ap3000m_16g: is_ap3000m_16g
	};
}

function find_hwmon_tach(hw_dir, pwm_idx) {
	let direct = hw_dir + '/fan' + pwm_idx + '_input';
	if (access(direct, 'r') == true)
		return direct;
	let files = lsdir(hw_dir) || [];
	sort(files);
	for (let f in files) {
		if (match(f, /^fan\d+_input$/))
			return hw_dir + '/' + f;
	}
	return null;
}

export function detect_adapters() {
	let list = [];

	// 1. hwmon PWM adapters (/sys/class/hwmon/hwmon*/pwm[1-9])
	let hw_root = sys_path('/sys/class/hwmon');
	let hw_dirs = lsdir(hw_root) || [];
	sort(hw_dirs);
	for (let h in hw_dirs) {
		if (!match(h, /^hwmon\d+$/))
			continue;
		let dir = hw_root + '/' + h;
		let name = read_trim(dir + '/name') || h;
		let entries = lsdir(dir) || [];
		sort(entries);
		for (let f in entries) {
			let m = match(f, /^pwm(\d+)$/);
			if (!m)
				continue;
			let idx = m[1];
			let logical_path = '/sys/class/hwmon/' + h + '/' + f;
			let full_path = dir + '/' + f;
			let en_full = dir + '/' + f + '_enable';
			let en_logical = access(en_full, 'r') == true ? ('/sys/class/hwmon/' + h + '/' + f + '_enable') : null;
			let rpm_full = find_hwmon_tach(dir, idx);
			let rpm_logical = rpm_full ? substr(rpm_full, length(sys_root())) : null;
			let is_pwmfan = (name == 'pwmfan' || name == 'pwm-fan');
			push(list, {
				id: 'hwmon:' + h + ':' + f,
				type: 'hwmon',
				type_label: 'hwmon 硬件 PWM',
				name: name + ' (' + f + ')',
				hw_name: name,
				path: logical_path,
				enable_path: en_logical,
				rpm_path: rpm_logical,
				period_path: null,
				max_raw: 255,
				priority: is_pwmfan ? 10 : 20,
				writable: access(full_path, 'w') == true
			});
		}
	}

	// 2. GPIO soft-PWM adapter (/sys/kernel/duty_cycle, kmod-airpi-gpio-fan)
	let soft_full = sys_path('/sys/kernel/duty_cycle');
	if (stat(soft_full)) {
		push(list, {
			id: 'softpwm:airpi_gpio_fan',
			type: 'softpwm',
			type_label: 'GPIO 软 PWM',
			name: 'airpi-gpio-fan (/sys/kernel/duty_cycle)',
			hw_name: 'airpi_gpio_fan',
			path: '/sys/kernel/duty_cycle',
			enable_path: null,
			rpm_path: null,
			period_path: null,
			max_raw: 255,
			priority: 30,
			writable: access(soft_full, 'w') == true
		});
	}

	// 3. Raw sysfs pwmchip (/sys/class/pwm/pwmchip*/pwm*/duty_cycle)
	let pwm_root = sys_path('/sys/class/pwm');
	let chips = lsdir(pwm_root) || [];
	sort(chips);
	for (let chip in chips) {
		if (!match(chip, /^pwmchip\d+$/))
			continue;
		let cdir = pwm_root + '/' + chip;
		let chs = lsdir(cdir) || [];
		sort(chs);
		for (let ch in chs) {
			if (!match(ch, /^pwm\d+$/))
				continue;
			let dc_full = cdir + '/' + ch + '/duty_cycle';
			if (!stat(dc_full))
				continue;
			let period_logical = stat(cdir + '/' + ch + '/period') ? ('/sys/class/pwm/' + chip + '/' + ch + '/period') : null;
			let en_logical = stat(cdir + '/' + ch + '/enable') ? ('/sys/class/pwm/' + chip + '/' + ch + '/enable') : null;
			let period_val = period_logical ? parse_int(read_trim(sys_path(period_logical)), 0) : 0;
			push(list, {
				id: 'pwmchip:' + chip + ':' + ch,
				type: 'pwmchip',
				type_label: 'Sysfs PWM',
				name: chip + '/' + ch,
				hw_name: chip,
				path: '/sys/class/pwm/' + chip + '/' + ch + '/duty_cycle',
				enable_path: en_logical,
				rpm_path: null,
				period_path: period_logical,
				max_raw: period_val > 0 ? period_val : 255,
				priority: 40,
				writable: access(dc_full, 'w') == true
			});
		}
	}

	// 4. Linux Thermal cooling_device (/sys/class/thermal/cooling_device*)
	let th_root = sys_path('/sys/class/thermal');
	let th_dirs = lsdir(th_root) || [];
	sort(th_dirs);
	for (let td in th_dirs) {
		if (!match(td, /^cooling_device\d+$/))
			continue;
		let cdir = th_root + '/' + td;
		let ctype = read_trim(cdir + '/type') || '';
		if (!match(lc(ctype), /fan/))
			continue;
		let max_st = parse_int(read_trim(cdir + '/max_state'), 0);
		if (max_st <= 0)
			continue;
		let cur_full = cdir + '/cur_state';
		if (!stat(cur_full))
			continue;
		push(list, {
			id: 'cooling:' + td,
			type: 'cooling',
			type_label: 'Thermal 散热档位',
			name: ctype + ' (' + td + ', 0-' + max_st + ')',
			hw_name: ctype,
			path: '/sys/class/thermal/' + td + '/cur_state',
			enable_path: null,
			rpm_path: null,
			period_path: null,
			max_raw: max_st,
			priority: 50,
			writable: access(cur_full, 'w') == true
		});
	}

	sort(list, function(a, b) {
		if (a.priority != b.priority)
			return a.priority - b.priority;
		return a.id < b.id ? -1 : (a.id > b.id ? 1 : 0);
	});
	return list;
}

export function select_adapter(cfg, adapters, binfo) {
	if (!adapters || length(adapters) == 0)
		return null;

	// Explicit path match
	if (cfg.driver_path && length(cfg.driver_path) > 0) {
		for (let a in adapters) {
			if (a.path == cfg.driver_path)
				return a;
		}
	}

	// Explicit driver type match
	if (cfg.driver && cfg.driver != 'auto') {
		for (let a in adapters) {
			if (a.type == cfg.driver && a.writable)
				return a;
		}
		for (let a in adapters) {
			if (a.type == cfg.driver)
				return a;
		}
	}

	// Auto mode: AP3000M 16GB prefers softpwm when available
	if (binfo && binfo.is_ap3000m_16g) {
		for (let a in adapters) {
			if (a.type == 'softpwm' && a.writable)
				return a;
		}
	}

	// Auto mode: highest-priority writable adapter
	for (let a in adapters) {
		if (a.writable)
			return a;
	}
	return adapters[0];
}

export function detect_driver_warnings(adapters, active) {
	let warns = [];
	let has_hwmon = false;
	let has_softpwm = false;
	for (let a in adapters) {
		if (a.type == 'hwmon')
			has_hwmon = true;
		if (a.type == 'softpwm')
			has_softpwm = true;
	}
	if (has_hwmon && has_softpwm) {
		push(warns, '同时检测到硬件 PWM 与 GPIO 软 PWM 接口，建议卸载未使用的驱动以避免引脚冲突');
	}
	if (active && active.type == 'hwmon' && active.enable_path) {
		let en = parse_int(read_trim(sys_path(active.enable_path)), null);
		if (en != null && en != 1) {
			push(warns, sprintf('当前 hwmon 接口 pwm_enable=%d（非手动接管态），写入占空比时将自动切换为 1', en));
		}
	}
	if (!active) {
		push(warns, '未探测到可用的风扇控制节点（hwmon / softpwm / pwmchip / cooling_device），仅保留温度监控');
	} else if (!active.writable) {
		push(warns, '当前风扇节点不可写：' + active.path);
	}
	return warns;
}

export function read_adapter_state(adapter, cfg_or_invert) {
	if (!adapter) {
		return {
			raw: null,
			duty: null,
			pct: null,
			rpm: null,
			pwm_enable: null
		};
	}
	let invert = (type(cfg_or_invert) == 'object') ? !!cfg_or_invert.pwm_invert : !!cfg_or_invert;
	let raw = parse_int(read_trim(sys_path(adapter.path)), null);
	let hw_duty = null;
	if (raw != null) {
		if (adapter.type == 'hwmon' || adapter.type == 'softpwm') {
			hw_duty = clamp(raw, 0, 255);
		} else if (adapter.type == 'cooling') {
			let mx = adapter.max_raw > 0 ? adapter.max_raw : 1;
			hw_duty = clamp(int((raw * 255 + int(mx / 2)) / mx), 0, 255);
		} else if (adapter.type == 'pwmchip') {
			let period = adapter.period_path ? parse_int(read_trim(sys_path(adapter.period_path)), 0) : adapter.max_raw;
			if (period > 255)
				hw_duty = clamp(int((raw * 255 + int(period / 2)) / period), 0, 255);
			else
				hw_duty = clamp(raw, 0, 255);
		}
	}
	let duty = (hw_duty != null) ? (invert ? (255 - hw_duty) : hw_duty) : null;
	let rpm = null;
	if (adapter.rpm_path) {
		let r = parse_int(read_trim(sys_path(adapter.rpm_path)), null);
		if (r != null && r >= 0 && r <= 30000)
			rpm = r;
	}
	let pwm_enable = null;
	if (adapter.enable_path)
		pwm_enable = parse_int(read_trim(sys_path(adapter.enable_path)), null);

	return {
		raw: raw,
		duty: duty,
		pct: duty_to_pct(duty),
		rpm: rpm,
		pwm_enable: pwm_enable
	};
}

export function write_adapter_duty(adapter, duty, cfg_or_invert) {
	let target = clamp(int(duty), 0, 255);
	let invert = (type(cfg_or_invert) == 'object') ? !!cfg_or_invert.pwm_invert : !!cfg_or_invert;
	if (!adapter)
		return { ok: false, error: '无可用风扇驱动接口', target_duty: target, actual_duty: null, readback_ok: false };

	let hw_duty = invert ? (255 - target) : target;
	let full_path = sys_path(adapter.path);
	let raw_to_write = hw_duty;

	if (adapter.type == 'hwmon') {
		if (adapter.enable_path) {
			let en_full = sys_path(adapter.enable_path);
			let cur_en = parse_int(read_trim(en_full), null);
			if (cur_en != null && cur_en != 1 && access(en_full, 'w') == true)
				writefile(en_full, '1\n');
		}
		raw_to_write = hw_duty;
	} else if (adapter.type == 'softpwm') {
		raw_to_write = hw_duty;
	} else if (adapter.type == 'cooling') {
		let mx = adapter.max_raw > 0 ? adapter.max_raw : 1;
		raw_to_write = clamp(int((hw_duty * mx + 127) / 255), 0, mx);
	} else if (adapter.type == 'pwmchip') {
		// Strict sysfs pwmchip order: period (already valid or set) -> duty_cycle -> enable
		let period = adapter.period_path ? parse_int(read_trim(sys_path(adapter.period_path)), 0) : adapter.max_raw;
		if (period <= 0 && adapter.period_path && access(sys_path(adapter.period_path), 'w') == true) {
			period = 40000;
			writefile(sys_path(adapter.period_path), sprintf('%d\n', period));
		}
		if (period > 255)
			raw_to_write = clamp(int((hw_duty * period + 127) / 255), 0, period);
		else
			raw_to_write = hw_duty;
	}

	if (writefile(full_path, sprintf('%d\n', raw_to_write)) == null) {
		return {
			ok: false,
			error: '写入风扇接口失败：' + adapter.path,
			target_duty: target,
			actual_duty: null,
			readback_ok: false
		};
	}

	if (adapter.type == 'pwmchip' && adapter.enable_path) {
		let en_full = sys_path(adapter.enable_path);
		let cur_en = parse_int(read_trim(en_full), null);
		if (cur_en == 0 && access(en_full, 'w') == true)
			writefile(en_full, '1\n');
	}

	let rb = read_adapter_state(adapter, invert);
	let diff = (rb.raw != null) ? (rb.raw - raw_to_write) : 999;
	if (diff < 0)
		diff = -diff;
	let tol = (adapter.type == 'pwmchip' && adapter.max_raw > 255) ? int(adapter.max_raw / 100) + 2 : 2;
	return {
		ok: true,
		target_duty: target,
		written_raw: raw_to_write,
		actual_raw: rb.raw,
		actual_duty: rb.duty,
		rpm: rb.rpm,
		readback_ok: diff <= tol
	};
}

function norm_key(s) {
	return replace(lc(trim('' + (s || ''))), /[^a-z0-9]+/g, '_');
}

function classify_sensor(hw_name, label, idx) {
	let n = lc(hw_name || '');
	let l = lc(label || '');
	let combined = n + ' ' + l;

	if (match(n, /^mt79.*phy0$/) || match(combined, /phy0|2\.4g|2g/))
		return { category: 'wifi', display: label ? ('Wi-Fi 2.4G · ' + label) : 'Wi-Fi 2.4G' };
	if (match(n, /^mt79.*phy1$/) || match(combined, /phy1|5g/))
		return { category: 'wifi', display: label ? ('Wi-Fi 5G · ' + label) : 'Wi-Fi 5G' };
	if (match(combined, /mt79|ath|iwlwifi|wlan|wifi/))
		return { category: 'wifi', display: label || ('Wi-Fi · ' + hw_name) };
	if (match(combined, /mdio|phy|eth|mt7530|switch|gmac/))
		return { category: 'phy', display: label || '以太网 PHY' };
	if (match(combined, /nvme|drivetemp|sata|ssd/))
		return { category: 'storage', display: label || ('存储 · ' + hw_name) };
	if (match(combined, /cpu|coretemp|k10temp|soc|x86_pkg|acpitz|package|bigcore|littlecore/)) {
		let lbl = label ? ('CPU · ' + label) : (idx > 1 ? ('CPU #' + idx) : 'CPU / SoC');
		return { category: 'cpu', display: lbl };
	}
	return {
		category: 'board',
		display: label || (idx > 1 ? (hw_name + ' #' + idx) : hw_name)
	};
}

function normalize_temp_c(raw_num) {
	if (raw_num == null)
		return null;
	let v = raw_num;
	if (v > 1000 || v < -1000)
		v = v / 1000.0;
	return round_int(v * 10.0) / 10.0;
}

function validate_temp_reading(temp_c) {
	if (temp_c == null)
		return { valid: false, reason: '读取失败' };
	if (temp_c == 0)
		return { valid: false, reason: '读数为 0°C（传感器未校准或未接线，已排除仲裁）' };
	if (temp_c < -40.0)
		return { valid: false, reason: '读数异常偏低（已排除仲裁）' };
	if (temp_c > 150.0)
		return { valid: false, reason: '读数超出有效量程（已排除仲裁）' };
	return { valid: true, reason: null };
}

function run_cmd_out(cmd) {
	let fd = popen(cmd, 'r');
	if (!fd)
		return '';
	let out = fd.read('all') || '';
	fd.close();
	return out;
}

export function read_modem_temp_live() {
	// Optional override for deterministic testing
	let fake_modem = read_trim(sys_path('/tmp/zwrt-fan-mock-modem-temp'));
	if (fake_modem != null && length(fake_modem) > 0) {
		let v = parse_num(fake_modem, null);
		if (v != null)
			return { found: true, source: 'mock', temp_c: normalize_temp_c(v) };
	}

	let now = time();
	// 1. Zero-fork FM350 exported temperature file (/tmp/zwrt-fm350-temp) with 180s staleness guard
	let fm_temp_path = sys_path('/tmp/zwrt-fm350-temp');
	let fm_temp_st = stat(fm_temp_path);
	let fm_temp_age = fm_temp_st && fm_temp_st.mtime ? (now - fm_temp_st.mtime) : 9999;
	let fm_temp_raw = (fm_temp_st && fm_temp_age >= -300 && fm_temp_age <= 180) ? read_trim(fm_temp_path) : null;
	if (fm_temp_raw != null && length(fm_temp_raw) > 0) {
		let v = parse_num(fm_temp_raw, null);
		if (v != null)
			return { found: true, source: 'fm350d', temp_c: normalize_temp_c(v) };
	}

	// 2. Zero-fork FM350 rpcd cache (/tmp/fm350.cache.status: line 1 epoch timestamp + JSON body) with 180s staleness guard
	let fm_cache_path = sys_path('/tmp/fm350.cache.status');
	let fm_cache = readfile(fm_cache_path);
	if (fm_cache != null && length(fm_cache) > 0) {
		let body = '' + fm_cache;
		let nl = index(body, '\n');
		let cache_fresh = true;
		if (nl >= 0 && match(substr(body, 0, nl), /^[0-9]+$/)) {
			let cache_ts = parse_int(substr(body, 0, nl), 0);
			let age = now - cache_ts;
			cache_fresh = (cache_ts > 0 && age >= -300 && age <= 180);
			body = substr(body, nl + 1);
		} else {
			let cst = stat(fm_cache_path);
			let age = cst && cst.mtime ? (now - cst.mtime) : 9999;
			cache_fresh = (age >= -300 && age <= 180);
		}
		if (cache_fresh) {
			let parsed = parse_json_safe(body, null);
			let tobj = parsed && parsed.status && parsed.status.temperature ? parsed.status.temperature : null;
			if (tobj) {
				let num = parse_num(tobj.peak ?? tobj.modem, null);
				if (num != null)
					return { found: true, source: 'fm350d', temp_c: normalize_temp_c(num) };
			}
		}
	}

	// Skip host external commands when running against a virtualized sys_root
	if (length(sys_root()) > 0)
		return { found: false, source: null, temp_c: null };

	// 3. fm350d CLI fallback (only if cache files absent)
	if (access('/usr/sbin/fm350d', 'x') == true || access('/usr/bin/fm350d', 'x') == true) {
		let raw = run_cmd_out('timeout 3 fm350d status 2>/dev/null');
		let parsed = parse_json_safe(raw, null);
		let tobj = parsed && parsed.status && parsed.status.temperature ? parsed.status.temperature : null;
		let t = tobj ? (tobj.peak ?? tobj.modem) : null;
		let num = parse_num(t, null);
		if (num != null)
			return { found: true, source: 'fm350d', temp_c: normalize_temp_c(num) };
		return { found: true, source: 'fm350d', temp_c: null };
	}

	// 4. ubus modem_ctrl fallback (only when modem_ctrl service is actually installed)
	if (stat('/etc/init.d/modem_ctrl') != null) {
		let mraw = run_cmd_out('timeout 2 ubus call modem_ctrl info 2>/dev/null');
		if (length(trim(mraw)) > 0) {
			let mp = parse_json_safe(mraw, null);
			if (mp) {
				let num = parse_num(mp.temperature ?? mp.temp ?? mp.modem_temp, null);
				return { found: true, source: 'modem_ctrl', temp_c: num != null ? normalize_temp_c(num) : null };
			}
		}
	}

	return { found: false, source: null, temp_c: null };
}

export function discover_and_read_sensors(cfg, modem_cache, now) {
	let ts = now || time();
	let disabled = {};
	for (let id in (cfg.disabled_sensors || []))
		disabled[id] = true;

	let sensors = [];
	let seen_norm = {};

	// 1. hwmon temperature inputs (device-indexed unique IDs + legacy unindexed disabled_sensors compat)
	let hw_root = sys_path('/sys/class/hwmon');
	let hw_dirs = lsdir(hw_root) || [];
	sort(hw_dirs);
	for (let h in hw_dirs) {
		if (!match(h, /^hwmon\d+$/))
			continue;
		let dir = hw_root + '/' + h;
		let hw_name = read_trim(dir + '/name') || h;
		let entries = lsdir(dir) || [];
		sort(entries);
		for (let f in entries) {
			let m = match(f, /^temp(\d+)_input$/);
			if (!m)
				continue;
			let idx = int(m[1]);
			let label = read_trim(dir + '/temp' + idx + '_label');
			let raw_val = parse_num(read_trim(dir + '/' + f), null);
			let temp_c = normalize_temp_c(raw_val);
			let check = validate_temp_reading(temp_c);
			let cls = classify_sensor(hw_name, label, idx);
			let nk = norm_key(hw_name);
			seen_norm[nk] = true;
			let id = 'hwmon:' + h + ':' + nk + ':temp' + idx;
			let legacy_id = 'hwmon:' + nk + ':temp' + idx;
			let en = !disabled[id] && !disabled[legacy_id];
			push(sensors, {
				id: id,
				name: cls.display,
				hw_name: hw_name,
				category: cls.category,
				path: '/sys/class/hwmon/' + h + '/' + f,
				temp_c: temp_c,
				valid: check.valid,
				enabled: en,
				active: check.valid && en,
				reason: !en ? '已手动排除温控仲裁' : check.reason
			});
		}
	}

	// 2. thermal_zone sensors (deduplicated against hwmon, zone-indexed unique IDs + legacy compat)
	let th_root = sys_path('/sys/class/thermal');
	let th_dirs = lsdir(th_root) || [];
	sort(th_dirs);
	for (let td in th_dirs) {
		if (!match(td, /^thermal_zone\d+$/))
			continue;
		let dir = th_root + '/' + td;
		let ztype = read_trim(dir + '/type') || td;
		let nk = norm_key(ztype);
		if (seen_norm[nk])
			continue;
		let raw_val = parse_num(read_trim(dir + '/temp'), null);
		let temp_c = normalize_temp_c(raw_val);
		let check = validate_temp_reading(temp_c);
		let cls = classify_sensor(ztype, null, 1);
		let id = 'tz:' + td + ':' + nk;
		let legacy_id = 'tz:' + nk;
		let en = !disabled[id] && !disabled[legacy_id];
		push(sensors, {
			id: id,
			name: cls.display,
			hw_name: ztype,
			category: cls.category,
			path: '/sys/class/thermal/' + td + '/temp',
			temp_c: temp_c,
			valid: check.valid,
			enabled: en,
			active: check.valid && en,
			reason: !en ? '已手动排除温控仲裁' : check.reason
		});
	}

	// 3. Optional 5G Modem temperature (low-frequency cached)
	if (cfg.modem_enable) {
		let cache = modem_cache || {};
		let need_refresh = (cache.ts == null) || ((ts - cache.ts) >= (cfg.slow_interval || 30));
		if (need_refresh) {
			let res = read_modem_temp_live();
			cache.ts = ts;
			cache.found = res.found;
			cache.source = res.source;
			cache.temp_c = res.temp_c;
		}
		if (cache.found) {
			let id = 'modem:5g';
			let en = !disabled[id];
			let check = validate_temp_reading(cache.temp_c);
			let offset = clamp(parse_int(cfg.modem_temp_offset, 0), -15, 15);
			let eff_t = (cache.temp_c != null) ? (round_int((cache.temp_c + offset) * 10.0) / 10.0) : null;
			push(sensors, {
				id: id,
				name: '5G 模组',
				hw_name: cache.source || 'modem',
				category: 'modem',
				path: cache.source == 'fm350d' ? 'fm350d status' : (cache.source || 'modem'),
				temp_c: cache.temp_c,
				effective_temp_c: eff_t,
				offset_c: offset,
				valid: check.valid,
				enabled: en,
				active: check.valid && en,
				age_sec: ts - (cache.ts || ts),
				reason: !en ? '已手动排除温控仲裁' : (check.reason || (offset != 0 ? sprintf('仲裁偏置 %+d°C (等效 %.1f°C)', offset, eff_t) : null))
			});
		}
	}

	// Aggregate temperature across active sensors (max or avg, honoring modem_temp_offset)
	let peak_temp = null;
	let raw_peak_temp = null;
	let sum_temp = 0.0;
	let dominant = null;
	let valid_count = 0;
	let active_count = 0;
	for (let s in sensors) {
		if (s.valid)
			valid_count++;
		if (s.active) {
			active_count++;
			let eff = (s.effective_temp_c != null) ? s.effective_temp_c : s.temp_c;
			sum_temp += eff;
			if (raw_peak_temp == null || s.temp_c > raw_peak_temp)
				raw_peak_temp = s.temp_c;
			if (peak_temp == null || eff > peak_temp) {
				peak_temp = eff;
				dominant = s;
			}
		}
	}

	if (cfg.agg_mode == 'avg' && active_count > 1)
		peak_temp = round_int((sum_temp / (active_count * 1.0)) * 10.0) / 10.0;

	for (let s in sensors)
		s.is_dominant = (dominant != null && s.id == dominant.id);

	return {
		sensors: sensors,
		peak_temp: peak_temp,
		raw_peak_temp: raw_peak_temp,
		agg_mode: cfg.agg_mode || 'max',
		dominant_id: dominant ? dominant.id : null,
		dominant_name: dominant ? dominant.name : null,
		valid_count: valid_count,
		active_count: active_count,
		total_count: length(sensors)
	};
}

export function eval_linear_raw(temp, pts) {
	let n = length(pts);
	if (temp <= pts[0].t)
		return pts[0].d;
	if (temp >= pts[n - 1].t)
		return pts[n - 1].d;
	for (let i = 0; i < n - 1; i++) {
		let a = pts[i];
		let b = pts[i + 1];
		if (temp >= a.t && temp <= b.t) {
			let ratio = ((temp - a.t) * 1.0) / ((b.t - a.t) * 1.0);
			return clamp(round_int(a.d + ratio * (b.d - a.d)), 0, 255);
		}
	}
	return pts[n - 1].d;
}

export function eval_stepped_band(temp, pts) {
	// pts[0] is idle floor; pts[1..n-1] are ascending threshold bands
	let n = length(pts);
	let band = 0;
	for (let i = 1; i < n; i++) {
		if (temp >= pts[i].t)
			band = i;
	}
	return band;
}

function eval_temp_for_duty_linear(duty, pts) {
	let n = length(pts);
	if (duty <= pts[0].d)
		return pts[0].t;
	if (duty >= pts[n - 1].d)
		return pts[n - 1].t;
	for (let i = 0; i < n - 1; i++) {
		let a = pts[i];
		let b = pts[i + 1];
		if (duty >= a.d && duty <= b.d) {
			if (b.d == a.d)
				return a.t;
			return a.t + (((duty - a.d) * (b.t - a.t)) * 1.0) / ((b.d - a.d) * 1.0);
		}
	}
	return pts[n - 1].t;
}

export function in_night_window(cfg, now, hour_override) {
	if (!cfg || !cfg.night_quiet_enable)
		return false;
	let start = clamp(parse_int(cfg.night_start, 23), 0, 23);
	let end = clamp(parse_int(cfg.night_end, 7), 0, 23);
	let h = (hour_override != null) ? clamp(parse_int(hour_override, 0), 0, 23) : localtime(now || time()).hour;
	if (start == end)
		return true;
	if (start > end)
		return (h >= start || h < end);
	return (h >= start && h < end);
}

export function compute_control(cfg, summary, ctrl, now, hour_override) {
	let ts = now || time();
	let pts = cfg.curve_points;
	let out = {
		target_duty: cfg.stop_duty,
		reason: '',
		mode_effective: cfg.mode,
		crit_active: false,
		fail_safe_active: false,
		selftest_active: false,
		selftest_remaining: 0,
		override_active: false,
		override_remaining: 0,
		override_label: '',
		override_duty: null,
		need_kickstart: false,
		night_quiet_active: false,
		ramping: false,
		ema_temp: null,
		hold_remaining: 0,
		band_idx: ctrl.band_idx ?? 0
	};

	// 1. Critical thermal guard FIRST (always uses RAW un-smoothed temp; preempts selftest, override, manual, night quiet & ramp!)
	let crit_t = (summary.raw_peak_temp != null) ? summary.raw_peak_temp : summary.peak_temp;
	if (cfg.crit_guard && crit_t != null && crit_t >= cfg.temp_crit) {
		out.target_duty = 255;
		out.mode_effective = 'crit_guard';
		out.crit_active = true;
		out.reason = sprintf('高温守护触发：%.1f°C ≥ %d°C，强制全速', crit_t, cfg.temp_crit);
		ctrl.fail_streak = 0;
		ctrl.crit_latched = true;
		ctrl.last_duty = 255;
		ctrl.last_change_ts = ts;
		return out;
	}

	// Release critical latch ONLY when a valid reading cools below temp_crit - hysteresis (never release on transient null!)
	if (ctrl.crit_latched) {
		let release_t = cfg.temp_crit - (cfg.hysteresis > 0 ? cfg.hysteresis : 2);
		if (crit_t == null || crit_t > release_t) {
			out.target_duty = 255;
			out.mode_effective = 'crit_guard';
			out.crit_active = true;
			out.reason = (crit_t == null)
				? '高温守护维持中（等待有效降温读数，保持全速）'
				: sprintf('高温守护维持中（降至 %d°C 以下恢复）', release_t);
			return out;
		}
		ctrl.crit_latched = false;
	}

	// 2. Hardware self-test / spin-start calibration override (strictly below Critical Thermal Guard)
	if (ctrl.selftest_until && ts < ctrl.selftest_until) {
		out.target_duty = ctrl.selftest_duty ?? 255;
		out.mode_effective = 'selftest';
		out.selftest_active = true;
		out.selftest_remaining = ctrl.selftest_until - ts;
		out.reason = sprintf('硬件试转测试中 · %d%%（剩余 %ds）', duty_to_pct(out.target_duty), out.selftest_remaining);
		ctrl.last_duty = out.target_duty;
		return out;
	}

	// 3. Temporary Boost / Quiet countdown override (never overrides Critical Thermal Guard above)
	if (ctrl.override_until && ts < ctrl.override_until) {
		ctrl.fail_streak = 0;
		let ov_duty = clamp(parse_int(ctrl.override_duty, 255), 0, 255);
		let rem = ctrl.override_until - ts;
		let rem_str = rem >= 60 ? sprintf('%dm %02ds', int(rem / 60), rem % 60) : sprintf('%ds', rem);
		let lbl = (ctrl.override_label && length(ctrl.override_label) > 0) ? ctrl.override_label : '临时调速';
		out.target_duty = ov_duty;
		out.mode_effective = 'override';
		out.override_active = true;
		out.override_remaining = rem;
		out.override_label = lbl;
		out.override_duty = ov_duty;
		out.reason = sprintf('%s倒计时中 · %d%%（剩余 %s，到期自动恢复）',
			lbl, duty_to_pct(ov_duty), rem_str);
		if (cfg.kickstart_enable && ctrl.last_written_duty === 0 && ov_duty > 0 && ov_duty < cfg.kickstart_duty)
			out.need_kickstart = true;
		ctrl.last_duty = ov_duty;
		ctrl.last_change_ts = ts;
		return out;
	}

	// 4. Manual mode
	if (cfg.mode == 'manual') {
		ctrl.fail_streak = 0;
		let prev = ctrl.last_written_duty;
		out.target_duty = clamp(cfg.manual_duty, 0, 255);
		out.mode_effective = 'manual';
		out.reason = out.target_duty == 0
			? '手动停转（高温守护仍武装）'
			: sprintf('手动固定转速 · %d%% (PWM %d)', duty_to_pct(out.target_duty), out.target_duty);
		if (cfg.kickstart_enable && prev === 0 && out.target_duty > 0 && out.target_duty < cfg.kickstart_duty)
			out.need_kickstart = true;
		ctrl.last_duty = out.target_duty;
		ctrl.last_change_ts = ts;
		return out;
	}

	// 4. Sensor failure failsafe
	if (summary.peak_temp == null) {
		ctrl.fail_streak = (ctrl.fail_streak || 0) + 1;
		if (ctrl.fail_streak >= cfg.fail_count) {
			out.target_duty = cfg.fail_duty;
			out.mode_effective = 'failsafe';
			out.fail_safe_active = true;
			out.reason = sprintf('连续 %d 轮无有效温度读数，启用安全兜底 (PWM %d)', ctrl.fail_streak, cfg.fail_duty);
			ctrl.last_duty = out.target_duty;
			return out;
		}
		out.target_duty = ctrl.last_duty != null ? ctrl.last_duty : cfg.stop_duty;
		out.reason = sprintf('等待有效传感器读数 (%d/%d)，保持当前转速', ctrl.fail_streak, cfg.fail_count);
		return out;
	}
	ctrl.fail_streak = 0;

	// 5. Auto curve evaluation (optional EMA smoothing + linear or stepped)
	let temp = summary.peak_temp;
	let ema_alpha = clamp(parse_int(cfg.temp_ema_alpha, 0), 0, 100);
	if (ema_alpha > 0 && ema_alpha < 100) {
		let a = ema_alpha / 100.0;
		ctrl.ema_temp = (ctrl.ema_temp == null) ? temp : (a * temp + (1.0 - a) * ctrl.ema_temp);
		temp = round_int(ctrl.ema_temp * 10.0) / 10.0;
		out.ema_temp = temp;
	} else {
		ctrl.ema_temp = temp;
	}
	let cur_duty = ctrl.last_duty;
	let last_ts = ctrl.last_change_ts || 0;
	let elapsed = last_ts > 0 ? (ts - last_ts) : cfg.min_hold;
	let hold_rem = elapsed < cfg.min_hold ? (cfg.min_hold - elapsed) : 0;

	if (cfg.curve_mode == 'stepped') {
		let desired_band = eval_stepped_band(temp, pts);
		let cur_band = ctrl.band_idx;
		if (cur_band == null || cur_band < 0 || cur_band >= length(pts)) {
			cur_band = desired_band;
			ctrl.last_change_ts = ts;
		} else if (desired_band > cur_band) {
			// Rising temperature: step up immediately
			cur_band = desired_band;
			ctrl.last_change_ts = ts;
		} else if (desired_band < cur_band) {
			// Cooling: enforce hysteresis AND min_hold
			let drop_band = cur_band;
			while (drop_band > desired_band) {
				let threshold = pts[drop_band].t - cfg.hysteresis;
				if (temp <= threshold)
					drop_band--;
				else
					break;
			}
			if (drop_band < cur_band) {
				if (hold_rem == 0) {
					cur_band = drop_band;
					ctrl.last_change_ts = ts;
				} else {
					out.hold_remaining = hold_rem;
				}
			}
		}
		ctrl.band_idx = cur_band;
		out.band_idx = cur_band;
		out.target_duty = pts[cur_band].d;
		out.reason = out.hold_remaining > 0
			? sprintf('阶梯温控 · 档位 %d（降速防抖保持剩余 %ds）', cur_band, out.hold_remaining)
			: sprintf('阶梯温控 · 档位 %d（%.1f°C -> %d%%）', cur_band, temp, duty_to_pct(out.target_duty));
	} else {
		// Smooth Linear Interpolation with anti-jitter deadband + cooling hysteresis + min_hold
		let raw_target = eval_linear_raw(temp, pts);
		if (cur_duty == null) {
			cur_duty = raw_target;
			ctrl.last_change_ts = ts;
		} else if (raw_target > cur_duty) {
			// Heating: respond promptly (deadband 3 PWM unless maxing out)
			if ((raw_target - cur_duty) >= 3 || raw_target == 255 || cur_duty == 0) {
				cur_duty = raw_target;
				ctrl.last_change_ts = ts;
			}
		} else if (raw_target < cur_duty) {
			let cur_equiv_temp = eval_temp_for_duty_linear(cur_duty, pts);
			if (temp <= (cur_equiv_temp - cfg.hysteresis)) {
				if (hold_rem == 0) {
					cur_duty = raw_target;
					ctrl.last_change_ts = ts;
				} else {
					out.hold_remaining = hold_rem;
				}
			}
		}
		out.target_duty = cur_duty;
		out.reason = out.hold_remaining > 0
			? sprintf('平滑温控 · %.1f°C（降速保持剩余 %ds）', temp, out.hold_remaining)
			: sprintf('平滑线性温控 · %.1f°C -> %d%%', temp, duty_to_pct(out.target_duty));
	}

	// 5b. Optional Night Quiet ceiling (never overrides Critical Thermal Guard above)
	let night_cap = null;
	if (cfg.night_quiet_enable && in_night_window(cfg, ts, hour_override)) {
		night_cap = clamp(parse_int(cfg.night_max_duty, 128), 0, 255);
		out.night_quiet_active = true;
		if (out.target_duty > night_cap) {
			out.target_duty = night_cap;
			out.reason = out.reason + sprintf(' · 夜间静音限速 ≤%d%%', duty_to_pct(night_cap));
		}
	}

	// 5b-2. Optional min_spin_duty deadband hysteresis (auto curve only; bypasses manual/override/selftest/crit_guard)
	let min_spin = clamp(parse_int(cfg.min_spin_duty, 0), 0, 200);
	if (min_spin > 0 && out.target_duty > 0 && out.target_duty < min_spin) {
		if (night_cap != null && night_cap < min_spin) {
			out.target_duty = 0;
			out.reason = out.reason + ' · 夜间上限低于起转下限停转';
		} else {
			let prev_w = ctrl.last_written_duty;
			if (prev_w == null || prev_w === 0) {
				out.target_duty = 0;
				out.reason = out.reason + sprintf(' · 低于起转下限 (<%d%% 保持停转)', duty_to_pct(min_spin));
			} else {
				let stop_thresh = int(min_spin * 60 / 100);
				if (out.target_duty < stop_thresh) {
					out.target_duty = 0;
					out.reason = out.reason + ' · 低于停转迟滞归零';
				} else {
					out.target_duty = min_spin;
					out.reason = out.reason + sprintf(' · 维持最低起转 %d%%', duty_to_pct(min_spin));
				}
			}
		}
	}

	// Persist desired post-curve duty before applying slew-rate ramping
	ctrl.last_duty = out.target_duty;

	// 5c. Startup Kickstart check BEFORE ramp_step so soft-ramp never clamps a fresh 0->target kickstart into stall deadzone
	if (cfg.kickstart_enable && ctrl.last_written_duty === 0 && out.target_duty > 0 && out.target_duty < cfg.kickstart_duty)
		out.need_kickstart = true;

	// 6. Optional PWM soft-ramp slew-rate limiter (bypassed when need_kickstart is active)
	let ramp = clamp(parse_int(cfg.ramp_step, 0), 0, 128);
	if (ramp > 0 && !out.need_kickstart && ctrl.last_written_duty != null) {
		let prev_w = ctrl.last_written_duty;
		if (out.target_duty > prev_w && (out.target_duty - prev_w) > ramp) {
			out.target_duty = prev_w + ramp;
			out.ramping = true;
			out.reason = out.reason + sprintf(' · 缓升中 (%d%%)', duty_to_pct(out.target_duty));
		} else if (out.target_duty < prev_w && (prev_w - out.target_duty) > ramp) {
			out.target_duty = prev_w - ramp;
			out.ramping = true;
			out.reason = out.reason + sprintf(' · 缓降中 (%d%%)', duty_to_pct(out.target_duty));
		}
	}

	return out;
}

export function write_state(st) {
	return atomic_write(run_dir() + '/state.json', sprintf('%J\n', st));
}

export function read_state() {
	return parse_json_safe(readfile(run_dir() + '/state.json'), null);
}

export function read_history() {
	let h = parse_json_safe(readfile(run_dir() + '/history.json'), null);
	return type(h) == 'array' ? h : [];
}

export function append_history(ts, peak_temp, duty, rpm, force) {
	let hist = read_history();
	let n = length(hist);
	let t10 = peak_temp != null ? round_int(peak_temp * 10.0) : null;
	if (!force && n > 0) {
		let last = hist[n - 1];
		if ((ts - last[0]) < 10 && last[2] == duty)
			return hist;
	}
	push(hist, [ ts, t10, duty, rpm ]);
	if (length(hist) > 180)
		hist = slice(hist, length(hist) - 180);
	atomic_write(run_dir() + '/history.json', sprintf('%J\n', hist));
	return hist;
}

export function log_path() {
	return run_dir() + '/fan.log';
}

export function log_event(cfg, level, msg) {
	let max_lvl = cfg ? (cfg.log_level ?? 1) : 1;
	if (max_lvl <= 0 || level > max_lvl)
		return;
	ensure_run_dir();
	let lt = localtime(time());
	let tag = level == 1 ? 'ERR' : (level == 2 ? 'INF' : 'DBG');
	let line = sprintf('%02d-%02d %02d:%02d:%02d [%s] %s',
		lt.mon, lt.mday, lt.hour, lt.min, lt.sec, tag, msg);
	let existing = readfile(log_path()) || '';
	let lines = length(existing) > 0 ? split(trim(existing), '\n') : [];
	push(lines, line);
	if (length(lines) > 200)
		lines = slice(lines, length(lines) - 200);
	atomic_write(log_path(), join('\n', lines) + '\n');
}

export function read_logs(limit) {
	let raw = readfile(log_path()) || '';
	if (length(trim(raw)) == 0)
		return [];
	let lines = split(trim(raw), '\n');
	let lim = limit || 120;
	if (length(lines) > lim)
		lines = slice(lines, length(lines) - lim);
	return lines;
}

export function clear_logs() {
	unlink(log_path());
	return true;
}

export function is_daemon_alive(st, now) {
	let ts = now || time();
	if (!st || !st.ts || !st.pid)
		return false;
	if ((ts - st.ts) > 90)
		return false;
	if (length(sys_root()) > 0)
		return true;
	return stat('/proc/' + st.pid) != null;
}

export function request_selftest(duration_sec, duty) {
	ensure_run_dir();
	let sec = clamp(parse_int(duration_sec, 5), 2, 15);
	let d = clamp(parse_int(duty, 255), 32, 255);
	let payload = { until: time() + sec, duty: d, duration: sec };
	atomic_write(run_dir() + '/selftest.json', sprintf('%J\n', payload));
	signal_daemon_wake();
	return payload;
}

export function read_selftest_req() {
	return parse_json_safe(readfile(run_dir() + '/selftest.json'), null);
}

export function clear_selftest_req() {
	unlink(run_dir() + '/selftest.json');
}

export function clear_temp_override(silent) {
	unlink(run_dir() + '/override.json');
	if (!silent)
		signal_daemon_wake();
}

export function set_temp_override(duration_sec, duty, label) {
	ensure_run_dir();
	let sec = parse_int(duration_sec, 0);
	if (sec <= 0) {
		clear_temp_override(false);
		return { active: false, duty: null, label: '', duration: 0, until: 0, remaining_sec: 0 };
	}
	sec = clamp(sec, 60, 7200);
	let d = clamp(parse_int(duty, 255), 0, 255);
	let lbl = trim('' + (label || (d >= 200 ? '临时强冷' : (d <= 96 ? '临时静音' : '临时定速'))));
	if (length(lbl) > 32)
		lbl = substr(lbl, 0, 32);
	let now = time();
	let payload = {
		until: now + sec,
		duty: d,
		duration: sec,
		label: lbl
	};
	atomic_write(run_dir() + '/override.json', sprintf('%J\n', payload));
	signal_daemon_wake();
	return {
		active: true,
		duty: d,
		label: lbl,
		duration: sec,
		until: payload.until,
		remaining_sec: sec
	};
}

export function read_temp_override(now) {
	let ts = now || time();
	let ov = parse_json_safe(readfile(run_dir() + '/override.json'), null);
	if (!ov || !ov.until || ov.duty == null)
		return null;
	if (ts >= ov.until)
		return { expired: true, until: ov.until };
	return {
		expired: false,
		active: true,
		duty: clamp(parse_int(ov.duty, 255), 0, 255),
		label: ov.label || '临时调速',
		duration: parse_int(ov.duration, 0),
		until: ov.until,
		remaining_sec: ov.until - ts
	};
}

export function resolve_webhook_cfg(cfg, c_override) {
	let out = {
		source: 'self',
		type: (cfg && cfg.webhook_type) || 'custom',
		url: trim('' + ((cfg && cfg.webhook_url) || '')),
		secret: trim('' + ((cfg && cfg.webhook_secret) || ''))
	};
	if (length(out.url) == 0 && cfg && cfg.webhook_reuse_fm350) {
		let c = c_override;
		if (!c) {
			try {
				c = cursor();
			} catch (e) {
				c = null;
			}
		}
		if (c) {
			try {
				let fu = trim('' + (c.get('fm350', 'main', 'webhook_url') ?? ''));
				if (is_valid_webhook_url(fu)) {
					let ft = trim('' + (c.get('fm350', 'main', 'webhook_type') ?? 'custom'));
					if (ft != 'feishu' && ft != 'wecom' && ft != 'telegram' && ft != 'bark')
						ft = 'custom';
					let fs_sec = trim('' + (c.get('fm350', 'main', 'webhook_secret') ?? ''));
					out.source = 'fm350';
					out.type = ft;
					out.url = fu;
					out.secret = fs_sec;
				}
			} catch (e) {}
		}
	}
	return out;
}

export function build_webhook_payload(kind, secret, event_code, title, detail) {
	let body = title + '\n' + detail;
	if (kind == 'feishu') {
		return {
			msg_type: 'text',
			content: { text: body }
		};
	}
	if (kind == 'wecom') {
		return {
			msgtype: 'text',
			text: { content: body }
		};
	}
	if (kind == 'telegram') {
		return {
			chat_id: secret || '',
			text: body
		};
	}
	if (kind == 'bark') {
		return {
			title: title,
			body: detail,
			group: 'ZWRT-Fan'
		};
	}
	return {
		event: event_code || 'fan_alert',
		source: 'zwrt-fancontrol',
		title: title,
		detail: detail,
		ts: time()
	};
}

let _wh_seq = 0;

const SHA256_K = [
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotr32(x, n) {
	let u = x & 0xffffffff;
	return ((u >> n) | ((u << (32 - n)) & 0xffffffff)) & 0xffffffff;
}

function sha256_bytes(bytes) {
	let msg = [];
	for (let i = 0; i < length(bytes); i++)
		push(msg, bytes[i] & 0xff);
	let bit_len = length(bytes) * 8;
	push(msg, 0x80);
	while ((length(msg) % 64) != 56)
		push(msg, 0);
	for (let s = 56; s >= 0; s -= 8)
		push(msg, (bit_len >> s) & 0xff);

	let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
	let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

	for (let off = 0; off < length(msg); off += 64) {
		let w = [];
		for (let i = 0; i < 16; i++) {
			let j = off + i * 4;
			push(w, ((msg[j] << 24) | (msg[j + 1] << 16) | (msg[j + 2] << 8) | msg[j + 3]) & 0xffffffff);
		}
		for (let i = 16; i < 64; i++) {
			let w15 = w[i - 15] & 0xffffffff;
			let w2 = w[i - 2] & 0xffffffff;
			let s0 = (rotr32(w15, 7) ^ rotr32(w15, 18) ^ (w15 >> 3)) & 0xffffffff;
			let s1 = (rotr32(w2, 17) ^ rotr32(w2, 19) ^ (w2 >> 10)) & 0xffffffff;
			push(w, (w[i - 16] + s0 + w[i - 7] + s1) & 0xffffffff);
		}
		let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, hh = h7;
		for (let i = 0; i < 64; i++) {
			let S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) & 0xffffffff;
			let ch = ((e & f) ^ (((~e) & 0xffffffff) & g)) & 0xffffffff;
			let t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) & 0xffffffff;
			let S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) & 0xffffffff;
			let maj = ((a & b) ^ (a & c) ^ (b & c)) & 0xffffffff;
			let t2 = (S0 + maj) & 0xffffffff;
			hh = g; g = f; f = e; e = (d + t1) & 0xffffffff;
			d = c; c = b; b = a; a = (t1 + t2) & 0xffffffff;
		}
		h0 = (h0 + a) & 0xffffffff;
		h1 = (h1 + b) & 0xffffffff;
		h2 = (h2 + c) & 0xffffffff;
		h3 = (h3 + d) & 0xffffffff;
		h4 = (h4 + e) & 0xffffffff;
		h5 = (h5 + f) & 0xffffffff;
		h6 = (h6 + g) & 0xffffffff;
		h7 = (h7 + hh) & 0xffffffff;
	}

	let out = [];
	for (let hv in [ h0, h1, h2, h3, h4, h5, h6, h7 ]) {
		push(out, (hv >> 24) & 0xff);
		push(out, (hv >> 16) & 0xff);
		push(out, (hv >> 8) & 0xff);
		push(out, hv & 0xff);
	}
	return out;
}

function str_to_bytes(s) {
	let str = '' + (s ?? '');
	let out = [];
	for (let i = 0; i < length(str); i++)
		push(out, ord(str, i) & 0xff);
	return out;
}

function hmac_sha256_raw(key_str, msg_str) {
	let kb = str_to_bytes(key_str);
	if (length(kb) > 64)
		kb = sha256_bytes(kb);
	while (length(kb) < 64)
		push(kb, 0);
	let ipad = [];
	let opad = [];
	for (let i = 0; i < 64; i++) {
		push(ipad, kb[i] ^ 0x36);
		push(opad, kb[i] ^ 0x5c);
	}
	let mb = str_to_bytes(msg_str);
	for (let i = 0; i < length(mb); i++)
		push(ipad, mb[i]);
	let inner = sha256_bytes(ipad);
	for (let i = 0; i < length(inner); i++)
		push(opad, inner[i]);
	return sha256_bytes(opad);
}

export function hmac_sha256_hex(key_str, msg_str) {
	let raw = hmac_sha256_raw(key_str, msg_str);
	let parts = [];
	for (let i = 0; i < length(raw); i++)
		push(parts, sprintf('%02x', raw[i]));
	return join('', parts);
}

export function hmac_sha256_b64(key_str, msg_str) {
	let raw = hmac_sha256_raw(key_str, msg_str);
	let tbl = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
	let out = [];
	let n = length(raw);
	for (let i = 0; i < n; i += 3) {
		let b0 = raw[i];
		let b1 = (i + 1 < n) ? raw[i + 1] : 0;
		let b2 = (i + 2 < n) ? raw[i + 2] : 0;
		let triple = (b0 << 16) | (b1 << 8) | b2;
		push(out, substr(tbl, (triple >> 18) & 0x3f, 1));
		push(out, substr(tbl, (triple >> 12) & 0x3f, 1));
		push(out, (i + 1 < n) ? substr(tbl, (triple >> 6) & 0x3f, 1) : '=');
		push(out, (i + 2 < n) ? substr(tbl, triple & 0x3f, 1) : '=');
	}
	return join('', out);
}

function shell_sq(s) {
	return "'" + replace('' + (s ?? ''), /'/g, "'\\''") + "'";
}

export function curl_cfg_esc(s) {
	let v = replace('' + (s ?? ''), /[\r\n]/g, '');
	v = replace(v, /\\/g, '\\\\');
	return replace(v, /"/g, '\\"');
}

function self_pid_str() {
	let raw = readfile('/proc/self/stat');
	if (raw) {
		let m = match(raw, /^([0-9]+)/);
		if (m)
			return m[1];
	}
	return '0';
}

function write_secret_file(path, content) {
	let fp = open(path, 'w', 384); // 0o600
	if (!fp)
		return false;
	let w = fp.write(content);
	fp.close();
	if (w == null) {
		unlink(path);
		return false;
	}
	return true;
}

function has_cmd(name) {
	return system([ 'sh', '-c', 'command -v ' + shell_sq(name) + ' >/dev/null 2>&1' ]) == 0;
}

export function send_webhook_alert(cfg, event_code, title, detail, c_override, opts) {
	let wh = resolve_webhook_cfg(cfg, c_override);
	if (length(wh.url) == 0)
		return { ok: false, error: '未配置 Webhook 地址，且未检测到可复用的 FM350 Webhook 通道' };

	let payload = build_webhook_payload(wh.type, wh.secret, event_code, title, detail);
	if (length(sys_root()) > 0 && getenv('ZWRT_FAN_EXEC_WH') != '1') {
		return {
			ok: true,
			mock: true,
			source: wh.source,
			type: wh.type,
			payload: payload
		};
	}

	// Pure-ucode Feishu HMAC-SHA256 signing (zero openssl-util dep, zero secret on argv)
	if (wh.type == 'feishu' && length(wh.secret) > 0) {
		let ts_str = '' + time();
		payload.timestamp = ts_str;
		payload.sign = hmac_sha256_b64(ts_str + '\n' + wh.secret, '');
	}

	let use_curl = has_cmd('curl');
	let use_uclient = !use_curl && has_cmd('uclient-fetch');
	if (!use_curl && !use_uclient) {
		return { ok: false, error: '未找到 curl 或 uclient-fetch，无法发送 Webhook', source: wh.source, type: wh.type };
	}
	if (use_uclient && wh.type == 'custom' && length(wh.secret) > 0) {
		return { ok: false, error: '未安装 curl，无法发送带 Bearer 认证头的自定义 Webhook', source: wh.source, type: wh.type };
	}

	let rdir = ensure_run_dir();
	_wh_seq++;
	let uniq = sprintf('%s_%d_%d', self_pid_str(), time(), _wh_seq);
	let tmp_body = rdir + '/wh_body_' + uniq + '.json';
	let tmp_cfg = rdir + '/wh_cfg_' + uniq + '.curl';
	let async_mode = !!(opts && opts.async);

	let body_json = sprintf('%J', payload);
	if (!write_secret_file(tmp_body, body_json)) {
		return { ok: false, error: '无法写入 Webhook 临时载荷文件', source: wh.source, type: wh.type };
	}

	if (use_curl) {
		let cfg_lines = [
			'url = "' + curl_cfg_esc(wh.url) + '"',
			'request = "POST"',
			'header = "Content-Type: application/json"',
			'data-binary = "@' + curl_cfg_esc(tmp_body) + '"',
			'connect-timeout = 5',
			'max-time = 10',
			'silent',
			'show-error',
			'fail'
		];
		if (wh.type == 'custom' && length(wh.secret) > 0)
			push(cfg_lines, 'header = "Authorization: Bearer ' + curl_cfg_esc(wh.secret) + '"');
		let cfg_text = join('\n', cfg_lines) + '\n';
		if (!write_secret_file(tmp_cfg, cfg_text)) {
			unlink(tmp_body);
			return { ok: false, error: '无法写入 curl 临时配置文件', source: wh.source, type: wh.type };
		}
	}

	// Never interpolate body_json, cfg_text, or secrets into sh -c argv; subshell only sees 0600 file paths
	let sh_script = 'umask 077; '
		+ 'BODY=' + shell_sq(tmp_body) + '; CFG=' + shell_sq(tmp_cfg) + '; '
		+ 'trap \'rm -f "$BODY" "$CFG"\' EXIT HUP INT TERM; ';
	if (use_curl) {
		sh_script += 'curl -K "$CFG" >/dev/null 2>&1';
	} else {
		sh_script += 'uclient-fetch -q -T 10 --post-file="$BODY" -O /dev/null ' + shell_sq(wh.url) + ' >/dev/null 2>&1';
	}

	if (async_mode) {
		let p = popen('(' + sh_script + ') </dev/null >/dev/null 2>&1 &', 'r');
		if (!p) {
			unlink(tmp_body);
			unlink(tmp_cfg);
			return { ok: false, error: '无法启动异步 Webhook 进程', source: wh.source, type: wh.type };
		}
		p.close();
		return { ok: true, async: true, source: wh.source, type: wh.type, fallback: use_uclient ? 'uclient-fetch' : 'curl' };
	}

	let rc = system([ 'sh', '-c', sh_script ]);
	unlink(tmp_body);
	unlink(tmp_cfg);
	if (rc != 0)
		return { ok: false, error: 'Webhook 推送失败 (exit ' + rc + ')', source: wh.source, type: wh.type };

	return { ok: true, source: wh.source, type: wh.type, fallback: use_uclient ? 'uclient-fetch' : 'curl' };
}

function local_day_key(ts) {
	let lt = localtime(ts || time());
	return sprintf('%04d-%02d-%02d', lt.year, lt.mon, lt.mday);
}

function empty_daily_stats(day) {
	return {
		day: day,
		samples: 0,
		peak_temp: null,
		peak_ts: null,
		peak_sensor: null,
		duty_sum: 0,
		avg_duty_pct: null,
		crit_events: 0,
		stall_events: 0,
		updated_ts: 0
	};
}

let _daily_cache = null;
let _daily_cache_dir = '';
let _daily_disk_ts = 0;

export function read_daily_stats(now) {
	let ts = now || time();
	let today = local_day_key(ts);
	let raw = parse_json_safe(readfile(run_dir() + '/daily_stats.json'), null);
	if (!raw || type(raw) != 'object' || raw.day != today)
		return empty_daily_stats(today);
	return raw;
}

export function update_daily_stats(now, peak_temp, dominant_name, duty, crit_active, stall_detected, prev_state, force_write) {
	let ts = now || time();
	let today = local_day_key(ts);
	let rdir = run_dir();
	let st = (_daily_cache && _daily_cache_dir == rdir && _daily_cache.day == today)
		? _daily_cache
		: read_daily_stats(ts);

	if (st.day != today) {
		st = empty_daily_stats(today);
		_daily_disk_ts = 0;
	}

	let is_new_peak = false;
	let is_event = false;
	st.samples = (st.samples || 0) + 1;
	if (duty != null) {
		st.duty_sum = (st.duty_sum || 0) + clamp(int(duty), 0, 255);
		st.avg_duty_pct = duty_to_pct(round_int((st.duty_sum * 1.0) / (st.samples * 1.0)));
	}
	if (peak_temp != null) {
		let pt = round_int(peak_temp * 10.0) / 10.0;
		if (st.peak_temp == null || pt > st.peak_temp) {
			st.peak_temp = pt;
			st.peak_ts = ts;
			st.peak_sensor = dominant_name || st.peak_sensor || null;
			is_new_peak = true;
		}
	}
	if (crit_active && !(prev_state && prev_state.crit_active)) {
		st.crit_events = (st.crit_events || 0) + 1;
		is_event = true;
	}
	if (stall_detected && !(prev_state && prev_state.stall_detected)) {
		st.stall_events = (st.stall_events || 0) + 1;
		is_event = true;
	}
	st.updated_ts = ts;
	_daily_cache = st;
	_daily_cache_dir = rdir;

	if (force_write || is_new_peak || is_event || st.samples == 1 || (ts - _daily_disk_ts) >= 60) {
		atomic_write(rdir + '/daily_stats.json', sprintf('%J\n', st));
		_daily_disk_ts = ts;
	}
	return st;
}

export function build_status(c_override) {
	let now = time();
	let cfg = load_config(c_override);
	let binfo = board_info();
	let adapters = detect_adapters();
	let active = select_adapter(cfg, adapters, binfo);
	let warnings = detect_driver_warnings(adapters, active);
	if (cfg.curve_warning)
		push(warnings, cfg.curve_warning);

	let st = read_state();
	let daemon_running = is_daemon_alive(st, now);
	let live_hw = read_adapter_state(active, cfg);

	// Prefer fresh daemon snapshot if alive (< 30s), otherwise probe live sensors directly
	let sensors_summary;
	if (daemon_running && st && st.sensors && (now - st.ts) <= 30) {
		sensors_summary = {
			sensors: st.sensors,
			peak_temp: st.peak_temp,
			dominant_id: st.dominant_id,
			dominant_name: st.dominant_name,
			valid_count: st.valid_count ?? 0,
			active_count: st.active_count ?? 0,
			total_count: length(st.sensors)
		};
	} else {
		sensors_summary = discover_and_read_sensors(cfg, {}, now);
	}

	let cur_duty = live_hw.duty != null ? live_hw.duty : (st ? st.actual_duty : null);
	let cur_pct = duty_to_pct(cur_duty);
	let selftest_req = read_selftest_req();
	let st_rem = (selftest_req && selftest_req.until > now) ? (selftest_req.until - now) : 0;
	let ov_req = read_temp_override(now);
	let ov_active = !!(ov_req && !ov_req.expired && ov_req.active);
	let ov_rem = ov_active ? ov_req.remaining_sec : 0;
	let crit_now = daemon_running && st ? !!st.crit_active : false;
	let ov_effective = ov_active && !crit_now && st_rem == 0;
	let ov_rem_str = ov_rem >= 60 ? sprintf('%dm %02ds', int(ov_rem / 60), ov_rem % 60) : sprintf('%ds', ov_rem);

	let wh_resolved = resolve_webhook_cfg(cfg, c_override);
	let pub_cfg = {};
	for (let k in cfg)
		pub_cfg[k] = (k == 'webhook_secret' || k == 'webhook_url') ? '' : cfg[k];
	pub_cfg.webhook_secret_set = length(cfg.webhook_secret || '') > 0;
	pub_cfg.webhook_url_set = length(cfg.webhook_url || '') > 0;
	pub_cfg.webhook_url_masked = mask_webhook_url(cfg.webhook_url || '');

	return {
		version: VERSION,
		ts: now,
		daemon_running: daemon_running,
		daemon_pid: daemon_running && st ? st.pid : null,
		daemon_uptime: daemon_running && st && st.started_ts ? (now - st.started_ts) : 0,
		board: binfo,
		config: pub_cfg,
		webhook_resolved: {
			ready: length(wh_resolved.url) > 0,
			source: wh_resolved.source,
			type: wh_resolved.type
		},
		daily_stats: read_daily_stats(now),
		presets: PRESETS,
		active_adapter: active,
		adapters: adapters,
		warnings: warnings,
		fan: {
			duty: cur_duty,
			pct: cur_pct,
			target_duty: st ? st.target_duty : cur_duty,
			raw: live_hw.raw,
			rpm: live_hw.rpm,
			pwm_enable: live_hw.pwm_enable,
			readback_ok: st ? (st.readback_ok !== false) : true,
			mode_effective: st_rem > 0 ? 'selftest' : (ov_effective ? 'override' : (daemon_running && st ? st.mode_effective : cfg.mode)),
			reason: st_rem > 0
				? sprintf('硬件满速自检中（剩余 %ds）', st_rem)
				: (ov_effective
					? sprintf('%s倒计时中 · %d%%（剩余 %s，到期自动恢复）', ov_req.label, duty_to_pct(ov_req.duty), ov_rem_str)
					: (daemon_running && st ? (st.reason || '') : (cfg.enabled ? '守护进程未运行，显示实时硬件读数' : '温控服务已禁用'))),
			crit_active: crit_now,
			fail_safe_active: daemon_running && st ? !!st.fail_safe_active : false,
			kickstart_active: daemon_running && st ? !!st.kickstart_active : false,
			night_quiet_active: daemon_running && st ? !!st.night_quiet_active : false,
			ramping: daemon_running && st ? !!st.ramping : false,
			stall_detected: daemon_running && st ? !!st.stall_detected : false,
			ema_temp: daemon_running && st ? st.ema_temp : null,
			hold_remaining: daemon_running && st ? (st.hold_remaining || 0) : 0,
			selftest_remaining: st_rem,
			override_active: ov_effective,
			override_remaining: ov_rem,
			override_duty: ov_active ? ov_req.duty : null,
			override_label: ov_active ? ov_req.label : ''
		},
		thermal: sensors_summary
	};
}
