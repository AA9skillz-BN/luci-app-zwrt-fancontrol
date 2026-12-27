'use strict';
// SPDX-License-Identifier: MIT
// Native ubus rpcd backend for ZWRT Universal Fan Control (luci.zwrt_fancontrol)

import * as core from 'zwrt_fan.core';

function apply_immediate_if_stopped(cfg) {
	let st = core.read_state();
	if (core.is_daemon_alive(st, time()))
		return;
	if (cfg.mode == 'manual') {
		let adapters = core.detect_adapters();
		let adapter = core.select_adapter(cfg, adapters, core.board_info());
		if (adapter && adapter.writable)
			core.write_adapter_duty(adapter, cfg.manual_duty, cfg);
	}
}

function reload_init_if_driver_changed(old_cfg, new_cfg) {
	let need_restart = (old_cfg.driver != new_cfg.driver)
		|| (old_cfg.fan_gpio != new_cfg.fan_gpio)
		|| (old_cfg.fan_freq != new_cfg.fan_freq)
		|| (old_cfg.enabled != new_cfg.enabled);
	if (need_restart) {
		if (new_cfg.enabled)
			system([ '/etc/init.d/zwrt-fancontrol', 'restart' ]);
		else
			system([ '/etc/init.d/zwrt-fancontrol', 'stop' ]);
		return true;
	}
	return false;
}

return {
	'luci.zwrt_fancontrol': {
		status: {
			call: function() {
				return core.build_status();
			}
		},

		history: {
			call: function() {
				return {
					points: core.read_history(),
					ts: time()
				};
			}
		},

		logs: {
			args: { limit: 120 },
			call: function(req) {
				let lim = core.clamp(core.parse_int(req.args.limit, 120), 10, 200);
				return {
					lines: core.read_logs(lim),
					ts: time()
				};
			}
		},

		clear_logs: {
			call: function() {
				core.clear_logs();
				return { ok: true };
			}
		},

		set_mode: {
			args: { mode: '', manual_duty: -1 },
			call: function(req) {
				let mode = req.args.mode ?? '';
				if (mode != 'auto' && mode != 'manual')
					return { ok: false, error: '无效的工作模式（仅支持 auto 或 manual）' };

				let cfg = core.load_config();
				cfg.mode = mode;

				if (mode == 'manual') {
					let md = core.parse_int(req.args.manual_duty, null);
					if (md == null || md < 0 || md > 255)
						return { ok: false, error: '手动占空比须在 0..255 之间' };
					cfg.manual_duty = md;
				}

				core.save_config(cfg);
				core.clear_temp_override(true);
				core.signal_daemon_wake();
				apply_immediate_if_stopped(cfg);

				return {
					ok: true,
					mode: cfg.mode,
					manual_duty: cfg.manual_duty,
					status: core.build_status()
				};
			}
		},

		apply_preset: {
			args: { preset: '' },
			call: function(req) {
				let id = req.args.preset ?? '';
				let p = core.PRESETS[id];
				if (!p)
					return { ok: false, error: '未知预设：' + id };

				let cfg = core.load_config();
				cfg.mode = 'auto';
				cfg.preset = p.id;
				cfg.curve_mode = p.curve_mode;
				cfg.curve_points = p.curve_points;
				cfg.hysteresis = p.hysteresis;
				cfg.min_hold = p.min_hold;
				cfg.kickstart_enable = p.kickstart_enable;
				core.save_config(cfg);
				core.clear_temp_override(true);
				core.signal_daemon_wake();

				return {
					ok: true,
					preset: p.id,
					status: core.build_status()
				};
			}
		},

		set_override: {
			args: { duration: 0, duty: 255, label: '' },
			call: function(req) {
				let dur = core.parse_int(req.args.duration, 0);
				if (dur <= 0) {
					core.clear_temp_override(false);
					return {
						ok: true,
						active: false,
						status: core.build_status()
					};
				}
				let st = core.read_state();
				if (!core.is_daemon_alive(st, time()))
					return { ok: false, error: '温控守护进程未运行，请先启动服务后再使用临时定时调速' };

				let duty = core.parse_int(req.args.duty, null);
				if (duty == null || duty < 0 || duty > 255)
					return { ok: false, error: '临时占空比须在 0..255 之间' };

				let ov = core.set_temp_override(dur, duty, req.args.label || '');
				return {
					ok: true,
					active: ov.active,
					duty: ov.duty,
					label: ov.label,
					duration: ov.duration,
					until: ov.until,
					remaining_sec: ov.remaining_sec,
					status: core.build_status()
				};
			}
		},

		set_config: {
			args: { config: {} },
			call: function(req) {
				let patch = req.args.config;
				if (type(patch) != 'object')
					return { ok: false, error: '缺少配置参数对象' };

				let old_cfg = core.load_config();
				let res = core.validate_config_patch(patch, old_cfg);
				if (!res.ok)
					return { ok: false, error: res.error };

				core.save_config(res.cfg);
				let restarted = reload_init_if_driver_changed(old_cfg, res.cfg);
				if (!restarted)
					core.signal_daemon_wake();

				return {
					ok: true,
					restarted: restarted,
					status: core.build_status()
				};
			}
		},

		selftest: {
			args: { duration: 5, duty: 255 },
			call: function(req) {
				let st = core.read_state();
				if (!core.is_daemon_alive(st, time()))
					return { ok: false, error: '温控守护进程未运行，请先启动服务后再执行硬件自检' };

				let sec = core.clamp(core.parse_int(req.args.duration, 5), 2, 15);
				let duty = core.clamp(core.parse_int(req.args.duty, 255), 32, 255);
				let payload = core.request_selftest(sec, duty);
				return {
					ok: true,
					duration: payload.duration,
					duty: payload.duty,
					until: payload.until
				};
			}
		},

		service_action: {
			args: { action: '' },
			call: function(req) {
				let act = req.args.action ?? '';
				if (act != 'start' && act != 'stop' && act != 'restart' && act != 'reload')
					return { ok: false, error: '不支持的服务操作' };
				let rc = system([ '/etc/init.d/zwrt-fancontrol', act ]);
				if (rc != 0)
					return { ok: false, error: '服务操作执行失败 (exit ' + rc + ')' };
				return {
					ok: true,
					action: act,
					status: core.build_status()
				};
			}
		},

		export_config: {
			call: function() {
				let cfg = core.load_config();
				let safe_cfg = {};
				for (let k in cfg)
					safe_cfg[k] = (k == 'webhook_secret' || k == 'webhook_url') ? '' : cfg[k];
				safe_cfg.webhook_secret_set = length(cfg.webhook_secret || '') > 0;
				safe_cfg.webhook_url_set = length(cfg.webhook_url || '') > 0;
				return {
					ok: true,
					schema: 1,
					version: core.VERSION,
					config: safe_cfg
				};
			}
		},

		test_webhook: {
			call: function() {
				let cfg = core.load_config();
				let b = core.board_info();
				let st = core.read_state();
				let temp_s = (st && st.peak_temp != null) ? sprintf('%.1f°C', st.peak_temp) : '未知';
				let duty_s = (st && st.actual_duty != null)
					? sprintf('%d%% (PWM %d)', core.duty_to_pct(st.actual_duty), st.actual_duty)
					: '未知';
				return core.send_webhook_alert(
					cfg,
					'fan_test',
					'【ZWRT 风扇告警测试】',
					sprintf('设备: %s\n当前温度: %s · 风扇转速: %s\n这是一条来自 ZWRT 智能风扇温控的测试推送。',
						b.model || b.board_name || 'Router', temp_s, duty_s)
				);
			}
		},

		import_config: {
			args: { config: {} },
			call: function(req) {
				let raw = req.args.config;
				if (type(raw) != 'object')
					return { ok: false, error: '导入配置须为 JSON 对象' };
				let payload = (type(raw.config) == 'object') ? raw.config : raw;
				let old_cfg = core.load_config();
				let res = core.validate_config_patch(payload, core.default_config());
				if (!res.ok)
					return { ok: false, error: res.error };
				core.save_config(res.cfg);
				if (!reload_init_if_driver_changed(old_cfg, res.cfg))
					core.signal_daemon_wake();
				return { ok: true, status: core.build_status() };
			}
		},

		reset_defaults: {
			call: function() {
				let old_cfg = core.load_config();
				let def = core.default_config();
				core.save_config(def);
				if (!reload_init_if_driver_changed(old_cfg, def))
					core.signal_daemon_wake();
				return { ok: true, status: core.build_status() };
			}
		}
	}
};
