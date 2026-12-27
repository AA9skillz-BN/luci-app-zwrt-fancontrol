'use strict';
'require view';
'require poll';
'require rpc';
'require ui';

var callStatus = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'status', expect: {} });
var callHistory = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'history', expect: {} });
var callLogs = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'logs', params: [ 'limit' ], expect: {} });
var callClearLogs = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'clear_logs', expect: {} });
var callSetMode = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'set_mode', params: [ 'mode', 'manual_duty' ], expect: {} });
var callSetOverride = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'set_override', params: [ 'duration', 'duty', 'label' ], expect: {} });
var callApplyPreset = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'apply_preset', params: [ 'preset' ], expect: {} });
var callSetConfig = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'set_config', params: [ 'config' ], expect: {} });
var callSelftest = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'selftest', params: [ 'duration', 'duty' ], expect: {} });
var callServiceAction = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'service_action', params: [ 'action' ], expect: {} });
var callExportConfig = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'export_config', expect: {} });
var callImportConfig = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'import_config', params: [ 'config' ], expect: {} });
var callResetDefaults = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'reset_defaults', expect: {} });
var callTestWebhook = rpc.declare({ object: 'luci.zwrt_fancontrol', method: 'test_webhook', expect: {} });

var SVG_NS = 'http://www.w3.org/2000/svg';

var QUICK_MODES = [
	{ id: 'auto', label: '智能温控', mode: 'auto', duty: null },
	{ id: 'quiet', label: '静音 25%', mode: 'manual', duty: 64 },
	{ id: 'cruise', label: '巡航 50%', mode: 'manual', duty: 128 },
	{ id: 'cool', label: '强冷 75%', mode: 'manual', duty: 192 },
	{ id: 'full', label: '全速 100%', mode: 'manual', duty: 255 },
	{ id: 'custom', label: '自定义', mode: 'custom', duty: null }
];

var TEMP_OVERRIDES = [
	{ id: 'boost15', label: '强冷 15m', duration: 900, duty: 255, kind: 'boost' },
	{ id: 'boost30', label: '强冷 30m', duration: 1800, duty: 255, kind: 'boost' },
	{ id: 'quiet30', label: '静音 30m', duration: 1800, duty: 80, kind: 'quiet' },
	{ id: 'quiet60', label: '静音 60m', duration: 3600, duty: 80, kind: 'quiet' }
];

var DEFAULT_PRESETS = {
	silent: {
		id: 'silent',
		name: '极致静音',
		desc: '低负载低温降噪，适合夜间或桌面摆放',
		curve_mode: 'linear',
		curve_points: [ { t: 45, d: 0 }, { t: 58, d: 80 }, { t: 74, d: 165 }, { t: 88, d: 255 } ],
		hysteresis: 5,
		min_hold: 90,
		kickstart_enable: true
	},
	balanced: {
		id: 'balanced',
		name: 'ZWRT 均衡',
		desc: '推荐 · 继承 AP3000M 实测 68°C 防抖基准，静音与散热均衡',
		curve_mode: 'linear',
		curve_points: [ { t: 35, d: 64 }, { t: 50, d: 128 }, { t: 68, d: 192 }, { t: 85, d: 255 } ],
		hysteresis: 4,
		min_hold: 60,
		kickstart_enable: true
	},
	performance: {
		id: 'performance',
		name: '强冷性能',
		desc: '提前提升风速，适合 5G 高负载或高温机柜环境',
		curve_mode: 'linear',
		curve_points: [ { t: 35, d: 96 }, { t: 48, d: 160 }, { t: 62, d: 215 }, { t: 76, d: 255 } ],
		hysteresis: 3,
		min_hold: 30,
		kickstart_enable: true
	}
};

var FAN_CACHE_KEY = 'zwrt.fan.snapshot.v1';
var FAN_CACHE_TTL_MS = 180000;

function readFanCache() {
	if (typeof sessionStorage === 'undefined')
		return null;
	try {
		var raw = sessionStorage.getItem(FAN_CACHE_KEY);
		if (!raw) return null;
		var obj = JSON.parse(raw);
		if (!obj || !obj.ts || (Date.now() - obj.ts) > FAN_CACHE_TTL_MS || !obj.status)
			return null;
		return obj;
	} catch (e) {
		return null;
	}
}

function writeFanCache(status, history, logs) {
	if (typeof sessionStorage === 'undefined' || !status)
		return;
	try {
		sessionStorage.setItem(FAN_CACHE_KEY, JSON.stringify({
			ts: Date.now(),
			status: status,
			history: Array.isArray(history) ? history : [],
			logs: Array.isArray(logs) ? logs : []
		}));
	} catch (e) {}
}

function injectCss() {
	if (typeof document === 'undefined' || !document.head)
		return;
	if (document.querySelector('link[data-zwrt-fan-css]'))
		return;
	document.head.appendChild(E('link', {
		'rel': 'stylesheet',
		'data-zwrt-fan-css': '1',
		'href': L.resource('view/zwrt-fancontrol/overview.css') + '?v=1.5.0'
	}));
}

function svgEl(tag, attrs, children) {
	var el = document.createElementNS(SVG_NS, tag);
	if (attrs) {
		Object.keys(attrs).forEach(function(k) {
			if (attrs[k] !== null && attrs[k] !== undefined)
				el.setAttribute(k, String(attrs[k]));
		});
	}
	if (children) {
		children.forEach(function(ch) {
			if (ch != null)
				el.appendChild(typeof ch === 'string' ? document.createTextNode(ch) : ch);
		});
	}
	return el;
}

function clamp(v, lo, hi) {
	return Math.max(lo, Math.min(hi, v));
}

function numOr(v, def) {
	if (v === '' || v === null || v === undefined)
		return def;
	var n = Number(v);
	return Number.isFinite(n) ? Math.trunc(n) : def;
}

function dutyToPct(duty) {
	if (duty === null || duty === undefined || isNaN(duty))
		return null;
	return clamp(Math.round(Number(duty) * 100 / 255), 0, 100);
}

function fmtTemp(t) {
	if (t === null || t === undefined || isNaN(t))
		return '—';
	return Number(t).toFixed(1) + '°C';
}

function fmtUptime(sec) {
	var s = Math.max(0, Math.floor(Number(sec || 0)));
	if (s < 60)
		return s + 's';
	var m = Math.floor(s / 60);
	if (m < 60)
		return m + 'm';
	var h = Math.floor(m / 60);
	if (h < 24)
		return h + 'h ' + (m % 60) + 'm';
	var d = Math.floor(h / 24);
	return d + 'd ' + (h % 24) + 'h';
}

function fmtCountdown(sec) {
	var s = Math.max(0, Math.floor(Number(sec || 0)));
	var m = Math.floor(s / 60);
	var r = s % 60;
	return m > 0 ? (m + 'm ' + (r < 10 ? '0' : '') + r + 's') : (r + 's');
}

function fmtClock(epoch) {
	if (!epoch)
		return '--:--';
	var d = new Date(Number(epoch) * 1000);
	if (isNaN(d.getTime()))
		return '--:--';
	function pad(n) { return n < 10 ? '0' + n : '' + n; }
	return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function tempLevelClass(tempC, valid) {
	if (!valid || tempC === null || tempC === undefined)
		return 'is-na';
	if (tempC >= 85)
		return 'is-err';
	if (tempC >= 72)
		return 'is-hot';
	if (tempC >= 58)
		return 'is-warn';
	if (tempC >= 42)
		return 'is-ok';
	return 'is-cool';
}

function clonePoints(pts) {
	return (pts || []).map(function(p) {
		return { t: Math.round(Number(p.t)), d: Math.round(Number(p.d)) };
	});
}

function cloneConfig(cfg) {
	var out = Object.assign({}, cfg || {});
	out.curve_points = clonePoints(cfg && cfg.curve_points ? cfg.curve_points : DEFAULT_PRESETS.balanced.curve_points);
	out.disabled_sensors = Array.isArray(cfg && cfg.disabled_sensors) ? cfg.disabled_sensors.slice() : [];
	return out;
}

function isRpcOk(res) {
	return !!(res && res.ok === true && !res.error);
}

function showConfirmModal(title, bodyText, confirmLabel, danger) {
	return new Promise(function(resolve) {
		var resolved = false;
		function done(val) {
			if (resolved)
				return;
			resolved = true;
			ui.hideModal();
			resolve(val);
		}
		ui.showModal(title, [
			E('p', { 'style': 'margin:0 0 14px; line-height:1.6;' }, bodyText),
			E('div', { 'class': 'right', 'style': 'display:flex; justify-content:flex-end; gap:8px;' }, [
				E('button', {
					'class': 'zfan-btn',
					'type': 'button',
					'click': function() { done(false); }
				}, '取消'),
				E('button', {
					'class': 'zfan-btn ' + (danger ? 'zfan-btn-danger' : 'zfan-btn-primary'),
					'type': 'button',
					'click': function() { done(true); }
				}, confirmLabel || '确认')
			])
		]);
	});
}

function buildCurvePathData(pts, curveMode, mapX, mapY, tMin, tMax) {
	if (!pts || pts.length < 2)
		return { line: '', area: '' };
	var segs = [];
	var first = pts[0];
	var last = pts[pts.length - 1];

	if (curveMode === 'stepped') {
		segs.push('M ' + mapX(tMin).toFixed(1) + ' ' + mapY(first.d).toFixed(1));
		for (var i = 1; i < pts.length; i++) {
			var prevD = pts[i - 1].d;
			segs.push('L ' + mapX(pts[i].t).toFixed(1) + ' ' + mapY(prevD).toFixed(1));
			segs.push('L ' + mapX(pts[i].t).toFixed(1) + ' ' + mapY(pts[i].d).toFixed(1));
		}
		segs.push('L ' + mapX(tMax).toFixed(1) + ' ' + mapY(last.d).toFixed(1));
	} else {
		segs.push('M ' + mapX(tMin).toFixed(1) + ' ' + mapY(first.d).toFixed(1));
		for (var j = 0; j < pts.length; j++)
			segs.push('L ' + mapX(pts[j].t).toFixed(1) + ' ' + mapY(pts[j].d).toFixed(1));
		segs.push('L ' + mapX(tMax).toFixed(1) + ' ' + mapY(last.d).toFixed(1));
	}
	var line = segs.join(' ');
	var area = line + ' L ' + mapX(tMax).toFixed(1) + ' ' + mapY(0).toFixed(1) +
		' L ' + mapX(tMin).toFixed(1) + ' ' + mapY(0).toFixed(1) + ' Z';
	return { line: line, area: area };
}

function makeSwitch(checked, onChange) {
	var input = E('input', { 'type': 'checkbox' });
	input.checked = !!checked;
	if (onChange)
		input.addEventListener('change', function() { onChange(input.checked, input); });
	return {
		input: input,
		node: E('label', { 'class': 'zfan-switch' }, [
			input,
			E('span', { 'class': 'zfan-switch-slider' })
		])
	};
}

function buildRotorSvg() {
	var blades = [];
	for (var i = 0; i < 6; i++) {
		blades.push(svgEl('path', {
			'd': 'M 32 32 C 28 22, 33 10, 42 12 C 48 14, 44 26, 35 31 Z',
			'fill': 'currentColor',
			'opacity': '0.92',
			'transform': 'rotate(' + (i * 60) + ' 32 32)'
		}));
	}
	blades.push(svgEl('circle', { 'cx': '32', 'cy': '32', 'r': '6.5', 'fill': 'currentColor' }));
	blades.push(svgEl('circle', { 'cx': '32', 'cy': '32', 'r': '2.6', 'fill': 'var(--zf-bg, #fff)' }));
	return svgEl('svg', {
		'class': 'zfan-rotor-svg',
		'viewBox': '0 0 64 64',
		'aria-hidden': 'true'
	}, blades);
}

function buildGaugeRingSvg() {
	var r = 34;
	var circ = 2 * Math.PI * r;
	var track = svgEl('circle', {
		'class': 'zfan-gauge-track',
		'cx': '40', 'cy': '40', 'r': String(r),
		'fill': 'none', 'stroke-width': '4.5'
	});
	var arc = svgEl('circle', {
		'class': 'zfan-gauge-arc',
		'cx': '40', 'cy': '40', 'r': String(r),
		'fill': 'none', 'stroke-width': '4.5',
		'stroke-linecap': 'round',
		'stroke-dasharray': circ.toFixed(2),
		'stroke-dashoffset': circ.toFixed(2),
		'transform': 'rotate(-90 40 40)'
	});
	var svg = svgEl('svg', {
		'class': 'zfan-gauge-svg',
		'viewBox': '0 0 80 80',
		'aria-hidden': 'true'
	}, [ track, arc ]);
	return { svg: svg, arc: arc, circ: circ };
}

function buildPresetIconSvg(id) {
	var paths = {
		silent: [ 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z' ],
		balanced: [ 'M12 2v4', 'M12 18v4', 'M4.93 4.93l2.83 2.83', 'M16.24 16.24l2.83 2.83', 'M2 12h4', 'M18 12h4', 'M4.93 19.07l2.83-2.83', 'M16.24 7.76l2.83-2.83' ],
		performance: [ 'M13 2 3 14h9l-1 8 10-12h-9l1-8z' ],
		custom: [ 'M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6' ]
	};
	var children = (paths[id] || paths.custom).map(function(d) {
		return svgEl('path', { 'd': d });
	});
	return svgEl('svg', {
		'viewBox': '0 0 24 24', 'width': '16', 'height': '16',
		'fill': 'none', 'stroke': 'currentColor', 'stroke-width': '1.9',
		'stroke-linecap': 'round', 'stroke-linejoin': 'round',
		'aria-hidden': 'true'
	}, children);
}

return view.extend({
	load: function() {
		injectCss();
		var cached = readFanCache();
		if (cached)
			return Promise.resolve([ cached.status, { points: cached.history || [] }, { lines: cached.logs || [] }, true ]);
		return Promise.all([
			callStatus().catch(function() { return null; }),
			callHistory().catch(function() { return { points: [] }; }),
			callLogs(120).catch(function() { return { lines: [] }; })
		]).then(function(res) {
			if (res[0])
				writeFanCache(res[0], res[1] && res[1].points, res[2] && res[2].lines);
			return [ res[0], res[1], res[2], false ];
		});
	},

	render: function(initial) {
		var status = initial[0] || {};
		var historyData = (initial[1] && Array.isArray(initial[1].points)) ? initial[1].points : [];
		var logLines = (initial[2] && Array.isArray(initial[2].lines)) ? initial[2].lines : [];
		var fromCache = !!initial[3];

		var activeTab = 'cockpit';
		var draft = cloneConfig(status.config || {});
		var draftDirty = false;
		var webhookSecretDirty = false;
		var webhookSecretCleared = false;
		var webhookUrlDirty = false;
		var webhookUrlCleared = false;
		var curveDragging = false;
		var pollInFlight = false;
		var lastSpinTestDuty = 0;
		var sliderOpen = (status.config && status.config.mode === 'manual');
		var sliderDuty = (status.config && status.config.manual_duty != null) ? Number(status.config.manual_duty) : 128;
		var sliderDragging = false;
		var busyAction = false;
		var toastTimer = null;
		var sensorTempHist = {};
		var lastSensorSampleTs = 0;

		var toastText = E('span', {}, '');
		var toastClose = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '关闭');
		var toastBox = E('div', { 'class': 'zfan-toast' }, [ toastText, toastClose ]);

		function showToast(msg, kind) {
			toastText.textContent = msg;
			toastBox.className = 'zfan-toast is-show ' + (kind === 'err' ? 'is-err' : (kind === 'warn' ? 'is-warn' : 'is-ok'));
			if (toastTimer)
				clearTimeout(toastTimer);
			toastTimer = setTimeout(function() {
				toastBox.className = 'zfan-toast';
			}, kind === 'err' ? 6000 : 3200);
		}
		toastClose.addEventListener('click', function() { toastBox.className = 'zfan-toast'; });

		var warningsBox = E('div', { 'class': 'zfan-warnings' });

		// ---------- Top Bar & 3-Tab Switcher ----------
		var versionPill = E('span', { 'class': 'zfan-pill' }, 'ZWRT Fan');
		var tabButtons = {};
		var tabDefs = [
			{ id: 'cockpit', label: '实时操控台' },
			{ id: 'curve', label: '温控曲线工坊' },
			{ id: 'hardware', label: '硬件与诊断' }
		];
		var tabBar = E('div', { 'class': 'zfan-tabs', 'role': 'tablist' }, tabDefs.map(function(t) {
			var b = E('button', {
				'class': 'zfan-tab' + (t.id === activeTab ? ' is-active' : ''),
				'type': 'button',
				'role': 'tab',
				'data-tab': t.id
			}, t.label);
			b.addEventListener('click', function() { switchTab(t.id); });
			tabButtons[t.id] = b;
			return b;
		}));

		var topbar = E('div', { 'class': 'zfan-topbar' }, [
			E('div', { 'class': 'zfan-heading' }, [
				E('h2', {}, 'ZWRT 风扇温控'),
				versionPill
			]),
			tabBar
		]);

		// =====================================================================
		// TAB 1: COCKPIT (Hero + Quick Mode Bar + Slider + Sensors + Trend)
		// =====================================================================
		var rotorSvg = buildRotorSvg();
		var gaugeRing = buildGaugeRingSvg();
		var rotorRing = E('div', { 'class': 'zfan-rotor-ring' }, [ gaugeRing.svg, rotorSvg ]);
		var bigPctEl = E('span', { 'class': 'zfan-big-pct' }, '—');
		var pwmSubEl = E('span', { 'class': 'zfan-pwm-sub' }, 'PWM —/255');
		var rpmPillEl = E('span', { 'class': 'zfan-pill is-brand', 'style': 'display:none;' }, '');
		var tempPillEl = E('span', { 'class': 'zfan-pill' }, '热源 —');
		var daemonPillEl = E('span', { 'class': 'zfan-pill' }, '状态未知');
		var guardPillEl = E('span', { 'class': 'zfan-pill' }, '高温守护');
		var overridePillEl = E('span', { 'class': 'zfan-pill is-hot', 'style': 'display:none;' }, '');
		var nightPillEl = E('span', { 'class': 'zfan-pill is-brand', 'style': 'display:none;' }, '夜间静音');
		var reasonEl = E('div', { 'class': 'zfan-reason' }, '正在读取风扇状态…');

		var modeBtns = {};
		var modeBar = E('div', { 'class': 'zfan-mode-bar' }, QUICK_MODES.map(function(m) {
			var btn = E('button', {
				'class': 'zfan-mode-btn',
				'type': 'button',
				'data-mode-id': m.id
			}, m.label);
			btn.addEventListener('click', function() { handleQuickMode(m); });
			modeBtns[m.id] = btn;
			return btn;
		}));

		var sliderValEl = E('span', { 'class': 'zfan-slider-val' }, '50% (PWM 128/255)');
		var rangeInput = E('input', {
			'class': 'zfan-range',
			'type': 'range',
			'min': '0',
			'max': '255',
			'step': '1',
			'value': String(sliderDuty)
		});
		var btnStopFan = E('button', { 'class': 'zfan-btn zfan-btn-danger zfan-btn-sm', 'type': 'button' }, '0% 停转');
		var btnApplySlider = E('button', { 'class': 'zfan-btn zfan-btn-primary zfan-btn-sm', 'type': 'button' }, '应用手动转速');
		var btnBackAuto = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '恢复智能温控');

		var sliderBox = E('div', { 'class': 'zfan-slider-box', 'style': sliderOpen ? '' : 'display:none;' }, [
			E('div', { 'class': 'zfan-slider-head' }, [
				E('span', { 'style': 'font-weight:600; font-size:13px;' }, '无极手动调速'),
				sliderValEl
			]),
			rangeInput,
			E('div', { 'class': 'zfan-slider-foot' }, [
				E('span', { 'class': 'zfan-sec-sub' }, '拖动滑块预览占空比；即使处于手动模式，达到高温守护阈值仍会强制全速'),
				E('div', { 'class': 'zfan-actions' }, [ btnStopFan, btnBackAuto, btnApplySlider ])
			])
		]);

		function syncSliderLabel() {
			sliderValEl.textContent = dutyToPct(sliderDuty) + '% (PWM ' + sliderDuty + '/255)';
		}
		rangeInput.addEventListener('pointerdown', function() { sliderDragging = true; });
		rangeInput.addEventListener('pointerup', function() { sliderDragging = false; });
		rangeInput.addEventListener('input', function() {
			sliderDuty = clamp(parseInt(rangeInput.value, 10) || 0, 0, 255);
			syncSliderLabel();
		});

		btnStopFan.addEventListener('click', function() {
			applyModeWithSafety('manual', 0);
		});
		btnApplySlider.addEventListener('click', function() {
			applyModeWithSafety('manual', sliderDuty);
		});
		btnBackAuto.addEventListener('click', function() {
			applyModeWithSafety('auto', -1);
		});

		var overrideBtns = {};
		var overrideStatusEl = E('span', { 'class': 'zfan-override-label' }, '临时定时（不改配置，到期自动恢复）：');
		var btnCancelOverride = E('button', {
			'class': 'zfan-btn zfan-btn-danger zfan-btn-sm',
			'type': 'button',
			'style': 'display:none;',
			'data-override-cancel': '1'
		}, '取消倒计时');
		btnCancelOverride.addEventListener('click', function() { cancelTempOverride(); });

		var overrideBar = E('div', { 'class': 'zfan-override-bar' }, [
			overrideStatusEl,
			E('div', { 'class': 'zfan-override-actions' }, TEMP_OVERRIDES.map(function(ov) {
				var btn = E('button', {
					'class': 'zfan-btn zfan-btn-sm zfan-ov-btn',
					'type': 'button',
					'data-override-id': ov.id
				}, (ov.kind === 'boost' ? '⚡ ' : '🌙 ') + ov.label);
				btn.addEventListener('click', function() { triggerTempOverride(ov); });
				overrideBtns[ov.id] = btn;
				return btn;
			}).concat([ btnCancelOverride ]))
		]);

		var heroCard = E('div', { 'class': 'zfan-card zfan-hero' }, [
			E('div', { 'class': 'zfan-hero-main' }, [
				E('div', { 'class': 'zfan-hero-left' }, [
					rotorRing,
					E('div', { 'class': 'zfan-metrics' }, [
						E('div', { 'class': 'zfan-metric-row' }, [ bigPctEl, pwmSubEl, rpmPillEl ]),
						E('div', { 'class': 'zfan-pills' }, [ tempPillEl, daemonPillEl, guardPillEl, overridePillEl, nightPillEl ]),
						reasonEl
					])
				])
			]),
			modeBar,
			overrideBar,
			sliderBox
		]);

		// Sensor Heatstrip Card
		var sensorSummarySub = E('span', { 'class': 'zfan-sec-sub' }, '');
		var sensorGrid = E('div', { 'class': 'zfan-sensor-grid' });
		var sensorCard = E('div', { 'class': 'zfan-card' }, [
			E('div', { 'class': 'zfan-sec-head' }, [
				E('h3', { 'class': 'zfan-sec-title' }, '多源热区监测'),
				sensorSummarySub
			]),
			sensorGrid
		]);

		// Trend Chart Card
		var kpiPeakEl = E('div', { 'class': 'zfan-kpi-val' }, '—');
		var kpiAvgEl = E('div', { 'class': 'zfan-kpi-val' }, '—');
		var kpiDutyEl = E('div', { 'class': 'zfan-kpi-val' }, '—');
		var kpiSpanEl = E('div', { 'class': 'zfan-kpi-val' }, '—');
		var dailyPeakEl = E('div', { 'class': 'zfan-daily-val' }, '—');
		var dailyPeakSubEl = E('div', { 'class': 'zfan-daily-sub' }, '等待采集');
		var dailyAvgDutyEl = E('div', { 'class': 'zfan-daily-val' }, '—');
		var dailyCritEl = E('div', { 'class': 'zfan-daily-val' }, '0 次');
		var dailyStallEl = E('div', { 'class': 'zfan-daily-val' }, '0 次');
		var dailyDayPill = E('span', { 'class': 'zfan-pill' }, '今日 24h 内存统计');
		var trendTooltip = E('div', { 'class': 'zfan-tooltip' });
		var trendHost = E('div', { 'class': 'zfan-chart-wrap' }, [ trendTooltip ]);

		var dailyStrip = E('div', { 'class': 'zfan-daily-box', 'data-daily-stats': '1' }, [
			E('div', { 'class': 'zfan-daily-head' }, [
				E('span', { 'class': 'zfan-daily-title' }, '今日热态摘要（零闪存写入）'),
				dailyDayPill
			]),
			E('div', { 'class': 'zfan-daily-grid' }, [
				E('div', { 'class': 'zfan-daily-cell' }, [
					E('div', { 'class': 'zfan-kpi-lbl' }, '今日最高温度'),
					dailyPeakEl,
					dailyPeakSubEl
				]),
				E('div', { 'class': 'zfan-daily-cell' }, [
					E('div', { 'class': 'zfan-kpi-lbl' }, '今日平均转速'),
					dailyAvgDutyEl,
					E('div', { 'class': 'zfan-daily-sub' }, '全天累计加权占比')
				]),
				E('div', { 'class': 'zfan-daily-cell' }, [
					E('div', { 'class': 'zfan-kpi-lbl' }, '高温守护触发'),
					dailyCritEl,
					E('div', { 'class': 'zfan-daily-sub' }, '达到临界强制全速')
				]),
				E('div', { 'class': 'zfan-daily-cell' }, [
					E('div', { 'class': 'zfan-kpi-lbl' }, '疑似堵转告警'),
					dailyStallEl,
					E('div', { 'class': 'zfan-daily-sub' }, 'PWM 输出但测速读数为零')
				])
			])
		]);

		function exportHistoryCsv() {
			var pts = historyData || [];
			var rows = [ 'timestamp,time_local,peak_temp_c,duty_pwm,duty_pct,rpm' ];
			pts.forEach(function(p) {
				var ts = p[0] != null ? String(p[0]) : '';
				var tLoc = p[0] != null ? fmtClock(p[0]) : '';
				var tempS = p[1] != null ? (Number(p[1]) / 10.0).toFixed(1) : '';
				var dutyS = p[2] != null ? String(p[2]) : '';
				var pctS = p[2] != null ? String(dutyToPct(p[2])) : '';
				var rpmS = p[3] != null ? String(p[3]) : '';
				rows.push([ ts, tLoc, tempS, dutyS, pctS, rpmS ].join(','));
			});
			var csv = '\uFEFF' + rows.join('\n') + '\n';
			if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
				var blob = new Blob([ csv ], { type: 'text/csv;charset=utf-8' });
				var url = URL.createObjectURL(blob);
				var a = document.createElement('a');
				a.href = url;
				a.download = 'zwrt-fancontrol-history.csv';
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
				showToast('已导出温控历史 CSV（共 ' + pts.length + ' 条采样）', 'ok');
			}
			return csv;
		}
		var btnExportCsv = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button', 'data-export-csv': '1' }, '导出历史 CSV');
		btnExportCsv.addEventListener('click', exportHistoryCsv);

		var trendCard = E('div', { 'class': 'zfan-card' }, [
			E('div', { 'class': 'zfan-sec-head' }, [
				E('h3', { 'class': 'zfan-sec-title' }, '温度与转速趋势'),
				E('div', { 'style': 'display:flex; align-items:center; gap:10px; flex-wrap:wrap;' }, [
					E('div', { 'class': 'zfan-chart-legend' }, [
						E('span', {}, [ E('span', { 'class': 'zfan-legend-dot', 'style': 'background:#f97316;' }), '最高温度 (°C)' ]),
						E('span', {}, [ E('span', { 'class': 'zfan-legend-dot', 'style': 'background:var(--zf-brand);' }), '风扇占空比 (%)' ])
					]),
					btnExportCsv
				])
			]),
			E('div', { 'class': 'zfan-kpi-strip' }, [
				E('div', { 'class': 'zfan-kpi' }, [ E('div', { 'class': 'zfan-kpi-lbl' }, '窗口峰值温度'), kpiPeakEl ]),
				E('div', { 'class': 'zfan-kpi' }, [ E('div', { 'class': 'zfan-kpi-lbl' }, '窗口平均温度'), kpiAvgEl ]),
				E('div', { 'class': 'zfan-kpi' }, [ E('div', { 'class': 'zfan-kpi-lbl' }, '当前占空比'), kpiDutyEl ]),
				E('div', { 'class': 'zfan-kpi' }, [ E('div', { 'class': 'zfan-kpi-lbl' }, '历史跨度'), kpiSpanEl ])
			]),
			trendHost,
			dailyStrip
		]);

		var cockpitPane = E('div', { 'style': 'display:flex; flex-direction:column; gap:16px;' }, [
			heroCard,
			sensorCard,
			trendCard
		]);

		// =====================================================================
		// TAB 2: CURVE STUDIO (Presets + Interactive Draggable SVG + Strategy)
		// =====================================================================
		var presetCards = {};
		var presetGrid = E('div', { 'class': 'zfan-preset-grid' });
		var btnLinear = E('button', { 'class': 'zfan-seg-btn', 'type': 'button' }, '平滑线性插值');
		var btnStepped = E('button', { 'class': 'zfan-seg-btn', 'type': 'button' }, '经典阶梯档位');
		var curveCanvas = E('div', { 'class': 'zfan-curve-canvas' });
		var pointsList = E('div', { 'class': 'zfan-points-list' });
		var btnAddPoint = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '+ 添加控制点');
		var curveHintEl = E('span', { 'class': 'zfan-sec-sub' }, '可直接拖拽曲线上的圆点调整温控拐点，或使用下方数值微调');

		var inpPoll = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '2', 'max': '60' });
		var inpHys = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '20' });
		var inpHold = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '600' });
		var selRampStep = E('select', { 'class': 'zfan-select' }, [
			E('option', { 'value': '0' }, '关闭 (即时响应)'),
			E('option', { 'value': '32' }, '平滑缓变 (32/轮 · 推荐)'),
			E('option', { 'value': '16' }, '极柔静音 (16/轮)'),
			E('option', { 'value': '8' }, '超缓无感 (8/轮)')
		]);
		var selEmaAlpha = E('select', { 'class': 'zfan-select' }, [
			E('option', { 'value': '0' }, '关闭 (原始瞬时温度)'),
			E('option', { 'value': '50' }, '均衡平滑 (α=0.5 · 推荐)'),
			E('option', { 'value': '30' }, '强滤波抗尖峰 (α=0.3)')
		]);
		selRampStep.addEventListener('change', function() { draft.ramp_step = numOr(selRampStep.value, 0); markDirty(); });
		selEmaAlpha.addEventListener('change', function() { draft.temp_ema_alpha = numOr(selEmaAlpha.value, 0); markDirty(); });
		var swKick = makeSwitch(true, function(v) { draft.kickstart_enable = v; markDirty(); });
		var inpKickDuty = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '64', 'max': '255' });
		var inpKickSec = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '1', 'max': '10' });
		var inpMinSpin = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '200', 'data-cfg-key': 'min_spin_duty' });

		var swCrit = makeSwitch(true, function(v) { draft.crit_guard = v; markDirty(); renderCurveEditor(); });
		var inpCritTemp = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '60', 'max': '120' });
		var inpFailDuty = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '255' });
		var inpFailCount = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '1', 'max': '20' });
		var inpStopDuty = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '255', 'data-cfg-key': 'stop_duty' });
		var swNight = makeSwitch(false, function(v) { draft.night_quiet_enable = v; markDirty(); renderCurveEditor(); });
		var inpNightStart = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '23' });
		var inpNightEnd = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '23' });
		var inpNightMax = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '255', 'data-cfg-key': 'night_max_duty' });

		var saveDot = E('span', { 'class': 'zfan-save-dot' });
		var saveStateText = E('span', { 'style': 'font-size:13px; font-weight:600;' }, '配置与设备同步');
		var btnDiscard = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '放弃未保存更改');
		var btnSaveCurve = E('button', { 'class': 'zfan-btn zfan-btn-primary', 'type': 'button', 'data-save-cfg': '1' }, '保存并立即生效');

		var saveBar = E('div', { 'class': 'zfan-savebar' }, [
			E('div', { 'class': 'zfan-save-status' }, [ saveDot, saveStateText ]),
			E('div', { 'class': 'zfan-actions' }, [ btnDiscard, btnSaveCurve ])
		]);

		function bindNumInput(input, key, redrawCurve) {
			input.addEventListener('change', function() {
				var v = parseInt(input.value, 10);
				if (!isNaN(v)) {
					draft[key] = v;
					if (key === 'hysteresis' || key === 'min_hold')
						draft.preset = 'custom';
					markDirty();
					if (redrawCurve)
						renderCurveEditor();
				}
			});
		}
		bindNumInput(inpPoll, 'poll_interval', false);
		bindNumInput(inpHys, 'hysteresis', true);
		bindNumInput(inpHold, 'min_hold', false);
		bindNumInput(inpKickDuty, 'kickstart_duty', false);
		bindNumInput(inpKickSec, 'kickstart_sec', false);
		bindNumInput(inpMinSpin, 'min_spin_duty', false);
		bindNumInput(inpCritTemp, 'temp_crit', true);
		bindNumInput(inpFailDuty, 'fail_duty', false);
		bindNumInput(inpFailCount, 'fail_count', false);
		bindNumInput(inpStopDuty, 'stop_duty', false);
		bindNumInput(inpNightStart, 'night_start', false);
		bindNumInput(inpNightEnd, 'night_end', false);
		bindNumInput(inpNightMax, 'night_max_duty', true);

		btnLinear.addEventListener('click', function() {
			draft.curve_mode = 'linear';
			markDirty();
			renderCurveEditor();
		});
		btnStepped.addEventListener('click', function() {
			draft.curve_mode = 'stepped';
			markDirty();
			renderCurveEditor();
		});

		btnAddPoint.addEventListener('click', function() {
			if (draft.curve_points.length >= 6)
				return;
			var pts = draft.curve_points;
			// Insert midpoint in largest temperature gap
			var bestIdx = 0;
			var bestGap = -1;
			for (var i = 0; i < pts.length - 1; i++) {
				var gap = pts[i + 1].t - pts[i].t;
				if (gap > bestGap) {
					bestGap = gap;
					bestIdx = i;
				}
			}
			if (bestGap < 4) {
				showToast('相邻控制点温差过小，无法继续插入', 'warn');
				return;
			}
			var a = pts[bestIdx];
			var b = pts[bestIdx + 1];
			pts.splice(bestIdx + 1, 0, {
				t: Math.round((a.t + b.t) / 2),
				d: Math.round((a.d + b.d) / 2)
			});
			draft.preset = 'custom';
			markDirty();
			renderCurveEditor();
		});

		btnDiscard.addEventListener('click', function() {
			draft = cloneConfig(status.config || {});
			draftDirty = false;
			webhookSecretDirty = false;
			webhookSecretCleared = false;
			webhookUrlDirty = false;
			webhookUrlCleared = false;
			clearDirty();
			syncDraftToControls();
			showToast('已放弃未保存的编辑内容', 'ok');
		});

		btnSaveCurve.addEventListener('click', saveDraftConfig);

		var curvePane = E('div', { 'style': 'display:none; flex-direction:column; gap:16px;' }, [
			E('div', { 'class': 'zfan-card' }, [
				E('div', { 'class': 'zfan-sec-head' }, [
					E('h3', { 'class': 'zfan-sec-title' }, '场景温控预设'),
					E('span', { 'class': 'zfan-sec-sub' }, '点击预设即时载入曲线预览，点击底部保存栏立即热生效')
				]),
				presetGrid
			]),
			E('div', { 'class': 'zfan-card' }, [
				E('div', { 'class': 'zfan-sec-head' }, [
					E('div', {}, [
						E('h3', { 'class': 'zfan-sec-title' }, '交互式温控曲线'),
						curveHintEl
					]),
					E('div', { 'class': 'zfan-seg' }, [ btnLinear, btnStepped ])
				]),
				curveCanvas,
				pointsList,
				E('div', { 'style': 'margin-top:10px; display:flex; justify-content:space-between; align-items:center;' }, [
					E('span', { 'class': 'zfan-sec-sub' }, '支持 2~6 个拐点；温度严格递增，占空比单调不降'),
					btnAddPoint
				])
			]),
			E('div', { 'class': 'zfan-two-col' }, [
				E('div', { 'class': 'zfan-card' }, [
					E('div', { 'class': 'zfan-sec-head' }, [
						E('h3', { 'class': 'zfan-sec-title' }, '防抖平滑与防停转')
					]),
					E('div', { 'class': 'zfan-form-list' }, [
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '温控采样周期 (秒)'),
								E('div', { 'class': 'zfan-form-desc' }, '每轮读取温度与评估占空比的间隔（2~60s）')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ inpPoll ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '降速迟滞回差 (°C)'),
								E('div', { 'class': 'zfan-form-desc' }, '升温立即响应，降温需低于回差才降速，防止风噪反复抽搐')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ inpHys ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '降速最小保持 (秒)'),
								E('div', { 'class': 'zfan-form-desc' }, '每次调速后至少保持该时长才允许降速（AP3000M 推荐 60s）')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ inpHold ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, 'PWM 斜坡缓变 (Soft Ramp)'),
								E('div', { 'class': 'zfan-form-desc' }, '限制每轮最大 PWM 变化步长，消除风速骤升骤降的突兀风噪（高温守护自动旁路）')
							]),
							E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:190px;' }, [ selRampStep ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '温度 EMA 平滑滤波'),
								E('div', { 'class': 'zfan-form-desc' }, '滤除短时测速尖峰毛刺防止误加速；高温守护仍直接读取原始瞬时温度')
							]),
							E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:190px;' }, [ selEmaAlpha ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '启动防停转脉冲 (Kickstart)'),
								E('div', { 'class': 'zfan-form-desc' }, '从 0% 起转至低转速时短暂加压，避免低占空比堵转')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ swKick.node ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '启动脉冲占空比 / 时长'),
								E('div', { 'class': 'zfan-form-desc' }, 'PWM (64..255) 与脉冲持续秒数 (1..10s)')
							]),
							E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:170px;' }, [ inpKickDuty, inpKickSec ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '最低起转占空比下限 (min_spin_duty)'),
								E('div', { 'class': 'zfan-form-desc' }, '自动曲线死区迟滞下限 (0=关闭, 1..200)；停转时低于此值保持 0%，转动时托底维持最低转速')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ inpMinSpin ])
						])
					])
				]),
				E('div', { 'class': 'zfan-card' }, [
					E('div', { 'class': 'zfan-sec-head' }, [
						E('h3', { 'class': 'zfan-sec-title' }, '三重硬件安全保护')
					]),
					E('div', { 'class': 'zfan-form-list' }, [
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '高温强制全速守护'),
								E('div', { 'class': 'zfan-form-desc' }, '达到临界温度时无视手动低速/停转，强制拉满 100% 散热')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ swCrit.node ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '高温守护阈值 (°C)'),
								E('div', { 'class': 'zfan-form-desc' }, '默认 95°C；降至「阈值 - 迟滞」以下自动解除')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ inpCritTemp ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '传感器失效兜底 (PWM / 次数)'),
								E('div', { 'class': 'zfan-form-desc' }, '连续 N 轮无任何有效温度时切换兜底风速（默认 255 / 3次）')
							]),
							E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:170px;' }, [ inpFailDuty, inpFailCount ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '服务停机保底占空比'),
								E('div', { 'class': 'zfan-form-desc' }, '退出或停止服务时保持该转速而非 0（默认 64 ≈ 25%）')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ inpStopDuty ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '夜间静音时段限速'),
								E('div', { 'class': 'zfan-form-desc' }, '指定夜间时段限制自动温控最高转速（超高温守护仍强制全速兜底）')
							]),
							E('div', { 'class': 'zfan-form-ctrl' }, [ swNight.node ])
						]),
						E('div', { 'class': 'zfan-form-row' }, [
							E('div', { 'class': 'zfan-form-info' }, [
								E('div', { 'class': 'zfan-form-title' }, '夜间时段 (起/止小时) 与上限 PWM'),
								E('div', { 'class': 'zfan-form-desc' }, '如 23 至 7 点，最高 PWM 128（≈50%）')
							]),
							E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:210px;' }, [ inpNightStart, inpNightEnd, inpNightMax ])
						])
					])
				])
			])
		]);

		// =====================================================================
		// TAB 3: HARDWARE, SENSORS & DIAGNOSTICS
		// =====================================================================
		var kvBoard = E('div', { 'class': 'zfan-kv-v' }, '—');
		var kvDriver = E('div', { 'class': 'zfan-kv-v' }, '—');
		var kvPath = E('div', { 'class': 'zfan-kv-v' }, '—');
		var kvTach = E('div', { 'class': 'zfan-kv-v' }, '—');

		var swEnabled = makeSwitch(true, function(v) { draft.enabled = v; markDirty(); });
		var selDriver = E('select', { 'class': 'zfan-select' }, [
			E('option', { 'value': 'auto' }, '自动探测（推荐）'),
			E('option', { 'value': 'hwmon' }, 'hwmon 硬件 PWM'),
			E('option', { 'value': 'cooling' }, 'Thermal 散热档位'),
			E('option', { 'value': 'pwmchip' }, 'Sysfs PWM'),
			E('option', { 'value': 'softpwm' }, 'GPIO 软 PWM (kmod-airpi-gpio-fan)')
		]);
		var selAdapterPath = E('select', { 'class': 'zfan-select' }, [
			E('option', { 'value': '' }, '按驱动类型自动选择')
		]);
		var inpGpio = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '2048' });
		var inpFreq = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '256', 'max': '100000' });
		var softpwmExtraRow = E('div', { 'class': 'zfan-form-row' }, [
			E('div', { 'class': 'zfan-form-info' }, [
				E('div', { 'class': 'zfan-form-title' }, 'GPIO 软 PWM 引脚与周期 (μs)'),
				E('div', { 'class': 'zfan-form-desc' }, '仅 AP3000M 16GB 等 softpwm 驱动生效（默认 GPIO 540 / 15000μs）')
			]),
			E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:190px;' }, [ inpGpio, inpFreq ])
		]);

		selDriver.addEventListener('change', function() {
			draft.driver = selDriver.value;
			markDirty();
			updateSoftpwmVisibility();
		});
		selAdapterPath.addEventListener('change', function() {
			draft.driver_path = selAdapterPath.value;
			markDirty();
		});
		bindNumInput(inpGpio, 'fan_gpio', false);
		bindNumInput(inpFreq, 'fan_freq', false);

		var btnSelftest = E('button', { 'class': 'zfan-btn zfan-btn-primary', 'type': 'button' }, '5 秒满速硬件自检');
		var btnSvcRestart = E('button', { 'class': 'zfan-btn', 'type': 'button' }, '重启守护进程');
		var btnSvcToggle = E('button', { 'class': 'zfan-btn zfan-btn-warn', 'type': 'button' }, '停止服务');
		var btnSaveHw = E('button', { 'class': 'zfan-btn zfan-btn-primary', 'type': 'button' }, '保存硬件与传感器设置');

		function triggerSpinTest(duty, label) {
			if (busyAction)
				return;
			busyAction = true;
			callSelftest(5, duty).then(function(r) {
				busyAction = false;
				if (!isRpcOk(r)) {
					showToast((r && r.error) || '触发试转测试失败', 'err');
					return;
				}
				showToast('已启动 5 秒 ' + label + '（PWM ' + duty + '），结束后自动恢复原策略', 'ok');
				refreshNow();
			}).catch(function(e) {
				busyAction = false;
				showToast('试转请求异常：' + e, 'err');
			});
		}

		btnSelftest.addEventListener('click', function() { triggerSpinTest(255, '100% 满速自检'); });

		var swPwmInvert = makeSwitch(false, function(v) { draft.pwm_invert = v; markDirty(); });
		var btnApplyMinSpin = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button', 'style': 'display:none;' }, '设为最低起转下限');
		btnApplyMinSpin.addEventListener('click', function() {
			if (lastSpinTestDuty > 0 && lastSpinTestDuty <= 200) {
				draft.min_spin_duty = lastSpinTestDuty;
				inpMinSpin.value = String(lastSpinTestDuty);
				markDirty();
				showToast('已将最低起转下限设为 PWM ' + lastSpinTestDuty + '（点击底部保存生效）', 'ok');
			}
		});

		var spinTestBtns = [
			{ duty: 51, label: '20% 起转测试' },
			{ duty: 77, label: '30% 静音测试' },
			{ duty: 102, label: '40% 巡航测试' }
		].map(function(item) {
			var b = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, item.label);
			b.addEventListener('click', function() {
				lastSpinTestDuty = item.duty;
				btnApplyMinSpin.textContent = '将 PWM ' + item.duty + ' 设为起转下限';
				btnApplyMinSpin.style.display = '';
				triggerSpinTest(item.duty, item.label);
			});
			return b;
		});

		btnSvcRestart.addEventListener('click', function() {
			runServiceAction('restart', '正在重启风扇守护进程…');
		});

		btnSvcToggle.addEventListener('click', function() {
			var running = !!(status && status.daemon_running);
			if (running) {
				showConfirmModal(
					'确认停止温控守护进程？',
					'停止后温控将暂停动态调节，风扇会保持在停机保底占空比（PWM ' + ((status.config && status.config.stop_duty) || 64) + '）以防闷烧。',
					'确认停止',
					true
				).then(function(ok) {
					if (ok)
						runServiceAction('stop', '正在停止守护进程…');
				});
			} else {
				runServiceAction('start', '正在启动守护进程…');
			}
		});

		btnSaveHw.addEventListener('click', saveDraftConfig);

		var swModem = makeSwitch(true, function(v) { draft.modem_enable = v; markDirty(); });
		var inpSlowInt = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '10', 'max': '300' });
		bindNumInput(inpSlowInt, 'slow_interval', false);
		var inpModemOffset = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '-15', 'max': '15' });
		bindNumInput(inpModemOffset, 'modem_temp_offset', false);
		var selAggMode = E('select', { 'class': 'zfan-select' }, [
			E('option', { 'value': 'max' }, '最高温度优先 (max · 推荐)'),
			E('option', { 'value': 'avg' }, '多源平均温度 (avg · 温和静音)')
		]);
		selAggMode.addEventListener('change', function() { draft.agg_mode = selAggMode.value; markDirty(); });
		var sensorMatrix = E('div', { 'class': 'zfan-matrix' });

		// Webhook Alert Controls (v1.4.0)
		var whStatusPill = E('span', { 'class': 'zfan-pill' }, '未配置通道');
		var swWhEnable = makeSwitch(false, function(v) { draft.webhook_enable = v; markDirty(); });
		var swWhReuse = makeSwitch(true, function(v) { draft.webhook_reuse_fm350 = v; markDirty(); });
		var selWhType = E('select', { 'class': 'zfan-select' }, [
			E('option', { 'value': 'custom' }, '自定义 JSON Webhook'),
			E('option', { 'value': 'feishu' }, '飞书机器人 (Feishu)'),
			E('option', { 'value': 'wecom' }, '企业微信机器人 (WeCom)'),
			E('option', { 'value': 'telegram' }, 'Telegram Bot'),
			E('option', { 'value': 'bark' }, 'Bark (iOS 推送)')
		]);
		var inpWhUrl = E('input', {
			'class': 'zfan-input',
			'type': 'text',
			'placeholder': 'https://...（留空且开启复用时自动读取 FM350 Webhook）'
		});
		var btnClearWhUrl = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '清空 URL');
		var inpWhSecret = E('input', {
			'class': 'zfan-input',
			'type': 'password',
			'placeholder': '可选 · 飞书签名密钥 / Custom Bearer / Telegram Chat ID'
		});
		var btnClearWhSecret = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '清空密钥');
		var btnTestWh = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button', 'data-wh-test': '1' }, '发送测试告警');
		var btnSaveWh = E('button', { 'class': 'zfan-btn zfan-btn-primary zfan-btn-sm', 'type': 'button' }, '保存告警设置');

		selWhType.addEventListener('change', function() { draft.webhook_type = selWhType.value; markDirty(); });
		inpWhUrl.addEventListener('input', function() {
			draft.webhook_url = inpWhUrl.value.trim();
			webhookUrlDirty = true;
			webhookUrlCleared = false;
			markDirty();
		});
		btnClearWhUrl.addEventListener('click', function() {
			draft.webhook_url = '';
			draft.webhook_url_set = false;
			draft.webhook_url_masked = '';
			inpWhUrl.value = '';
			inpWhUrl.setAttribute('placeholder', 'https://...（留空且开启复用时自动读取 FM350 Webhook）');
			webhookUrlDirty = false;
			webhookUrlCleared = true;
			markDirty();
			showToast('保存后将清空已存独立 Webhook URL', 'warn');
		});
		inpWhSecret.addEventListener('input', function() {
			draft.webhook_secret = inpWhSecret.value;
			webhookSecretDirty = true;
			webhookSecretCleared = false;
			markDirty();
		});
		btnClearWhSecret.addEventListener('click', function() {
			draft.webhook_secret = '';
			draft.webhook_secret_set = false;
			inpWhSecret.value = '';
			inpWhSecret.setAttribute('placeholder', '可选 · 飞书签名密钥 / Custom Bearer / Telegram Chat ID');
			webhookSecretDirty = false;
			webhookSecretCleared = true;
			markDirty();
			showToast('保存后将清空已存 Webhook 密钥', 'warn');
		});
		btnSaveWh.addEventListener('click', saveDraftConfig);
		btnTestWh.addEventListener('click', function() {
			if (busyAction)
				return;
			busyAction = true;
			btnTestWh.disabled = true;
			callTestWebhook().then(function(r) {
				busyAction = false;
				btnTestWh.disabled = false;
				if (!isRpcOk(r)) {
					showToast((r && r.error) || '测试告警推送失败（请先保存配置并检查地址）', 'err');
					return;
				}
				var srcLbl = r.source === 'fm350' ? '复用 FM350' : '独立配置';
				showToast('测试告警推送成功（' + srcLbl + ' · ' + (r.type || 'custom') + '）', 'ok');
			}).catch(function(e) {
				busyAction = false;
				btnTestWh.disabled = false;
				showToast('测试告警请求异常：' + e, 'err');
			});
		});

		var selLogLevel = E('select', { 'class': 'zfan-select', 'style': 'width:150px;' }, [
			E('option', { 'value': '0' }, '0 · 关闭日志'),
			E('option', { 'value': '1' }, '1 · 仅错误（推荐）'),
			E('option', { 'value': '2' }, '2 · 调速与事件'),
			E('option', { 'value': '3' }, '3 · 详细调试')
		]);
		selLogLevel.addEventListener('change', function() {
			draft.log_level = numOr(selLogLevel.value, 1);
			markDirty();
		});

		var btnRefreshLogs = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '刷新日志');
		var btnClearLogs = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '清空日志');
		var btnExportCfg = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '导出配置 JSON');
		var btnImportCfg = E('button', { 'class': 'zfan-btn zfan-btn-sm', 'type': 'button' }, '导入配置 JSON');
		var btnResetCfg = E('button', { 'class': 'zfan-btn zfan-btn-danger zfan-btn-sm', 'type': 'button' }, '恢复出厂默认');
		var logPre = E('pre', { 'class': 'zfan-console' }, '暂无运行日志');

		btnRefreshLogs.addEventListener('click', fetchLogs);
		btnClearLogs.addEventListener('click', function() {
			callClearLogs().then(function(r) {
				if (isRpcOk(r)) {
					logLines = [];
					renderLogs();
					showToast('已清空运行日志', 'ok');
				}
			});
		});

		btnExportCfg.addEventListener('click', function() {
			callExportConfig().then(function(r) {
				if (!isRpcOk(r)) {
					showToast((r && r.error) || '导出配置失败', 'err');
					return;
				}
				var text = JSON.stringify(r, null, 2);
				var blob = new Blob([ text ], { type: 'application/json' });
				var url = URL.createObjectURL(blob);
				var a = document.createElement('a');
				a.href = url;
				a.download = 'zwrt-fancontrol-config.json';
				document.body.appendChild(a);
				a.click();
				document.body.removeChild(a);
				setTimeout(function() { URL.revokeObjectURL(url); }, 1000);
				showToast('配置已导出为 zwrt-fancontrol-config.json', 'ok');
			});
		});

		btnImportCfg.addEventListener('click', function() {
			var ta = E('textarea', { 'class': 'zfan-textarea', 'placeholder': '粘贴此前导出的 zwrt-fancontrol JSON 配置…' });
			var errEl = E('div', { 'style': 'color:var(--zf-err); font-size:12px; margin-top:6px;' });
			ui.showModal('导入风扇温控配置', [
				ta,
				errEl,
				E('div', { 'style': 'display:flex; justify-content:flex-end; gap:8px; margin-top:12px;' }, [
					E('button', { 'class': 'zfan-btn', 'type': 'button', 'click': function() { ui.hideModal(); } }, '取消'),
					E('button', {
						'class': 'zfan-btn zfan-btn-primary',
						'type': 'button',
						'click': function() {
							var parsed;
							try {
								parsed = JSON.parse(ta.value);
							} catch (e) {
								errEl.textContent = 'JSON 解析失败：' + e.message;
								return;
							}
							callImportConfig(parsed).then(function(r) {
								if (!isRpcOk(r)) {
									errEl.textContent = (r && r.error) || '导入校验失败';
									return;
								}
								ui.hideModal();
								draftDirty = false;
								webhookSecretDirty = false;
								webhookSecretCleared = false;
								webhookUrlDirty = false;
								webhookUrlCleared = false;
								clearDirty();
								if (r.status)
									applyStatus(r.status);
								showToast('配置导入成功并已热生效', 'ok');
							}).catch(function(e) {
								errEl.textContent = '请求异常：' + e;
							});
						}
					}, '校验并导入')
				])
			]);
		});

		btnResetCfg.addEventListener('click', function() {
			showConfirmModal(
				'恢复 ZWRT 出厂默认温控？',
				'将重置曲线为 ZWRT 均衡（平滑线性 + 68°C / 迟滞 4°C / 保持 60s）并恢复所有安全保护默认值。',
				'确认重置',
				true
			).then(function(ok) {
				if (!ok)
					return;
				callResetDefaults().then(function(r) {
					if (!isRpcOk(r)) {
						showToast((r && r.error) || '重置失败', 'err');
						return;
					}
					draftDirty = false;
					webhookSecretDirty = false;
					webhookSecretCleared = false;
					webhookUrlDirty = false;
					webhookUrlCleared = false;
					clearDirty();
					if (r.status)
						applyStatus(r.status);
					showToast('已恢复 ZWRT 默认温控配置', 'ok');
				});
			});
		});

		var hardwarePane = E('div', { 'style': 'display:none; flex-direction:column; gap:16px;' }, [
			E('div', { 'class': 'zfan-card' }, [
				E('div', { 'class': 'zfan-sec-head' }, [
					E('h3', { 'class': 'zfan-sec-title' }, '硬件驱动适配器与自检'),
					E('div', { 'class': 'zfan-actions' }, [ btnSelftest, btnSvcRestart, btnSvcToggle ])
				]),
				E('div', { 'class': 'zfan-kv-grid' }, [
					E('div', { 'class': 'zfan-kv' }, [ E('div', { 'class': 'zfan-kv-k' }, '当前机型'), kvBoard ]),
					E('div', { 'class': 'zfan-kv' }, [ E('div', { 'class': 'zfan-kv-k' }, '命中驱动接口'), kvDriver ]),
					E('div', { 'class': 'zfan-kv' }, [ E('div', { 'class': 'zfan-kv-k' }, 'Sysfs 控制节点'), kvPath ]),
					E('div', { 'class': 'zfan-kv' }, [ E('div', { 'class': 'zfan-kv-k' }, '硬件测速针脚 (RPM)'), kvTach ])
				]),
				E('div', { 'class': 'zfan-spintest-bar' }, [
					E('span', { 'class': 'zfan-sec-sub' }, '起转甜点快速试转（5 秒自动恢复，辅助测出最低起转 PWM）：'),
					E('div', { 'class': 'zfan-actions' }, spinTestBtns.concat([ btnApplyMinSpin ]))
				]),
				E('div', { 'class': 'zfan-form-list' }, [
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '启用 ZWRT 风扇温控服务'),
							E('div', { 'class': 'zfan-form-desc' }, '关闭将停止守护进程并保持停机保底占空比')
						]),
						E('div', { 'class': 'zfan-form-ctrl' }, [ swEnabled.node ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, 'PWM 反相输出 (pwm_invert)'),
							E('div', { 'class': 'zfan-form-desc' }, '适配低电平有效反相风扇主板（写硬件前自动映射 255 - duty，界面仍展示真实转速百分比）')
						]),
						E('div', { 'class': 'zfan-form-ctrl' }, [ swPwmInvert.node ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '驱动调度模式'),
							E('div', { 'class': 'zfan-form-desc' }, '自动探测支持 hwmon PWM / thermal / pwmchip 及 AP3000M 16GB 软 PWM')
						]),
						E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:240px;' }, [ selDriver ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '指定硬件节点（可选）'),
							E('div', { 'class': 'zfan-form-desc' }, '多风扇设备可手动绑定具体 sysfs 路径')
						]),
						E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:280px;' }, [ selAdapterPath ])
					]),
					softpwmExtraRow
				])
			]),
			E('div', { 'class': 'zfan-card' }, [
				E('div', { 'class': 'zfan-sec-head' }, [
					E('h3', { 'class': 'zfan-sec-title' }, '温度传感器仲裁矩阵'),
					E('span', { 'class': 'zfan-sec-sub' }, '关闭某个传感器仅将其排除出控温仲裁，概览页仍保留真实读数')
				]),
				E('div', { 'class': 'zfan-form-list', 'style': 'margin-bottom:14px;' }, [
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '多传感器温控聚合策略'),
							E('div', { 'class': 'zfan-form-desc' }, 'max 取全部有效热源最高值（安全优先）；avg 取多源均值降低单一局部热源扰动')
						]),
						E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:220px;' }, [ selAggMode ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '5G 模组低频测温 (fm350d / modem_ctrl)'),
							E('div', { 'class': 'zfan-form-desc' }, '按下方周期查询外部 5G 模组温度并纳入温控仲裁')
						]),
						E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:190px;' }, [ swModem.node, inpSlowInt ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '5G 模组仲裁温度偏置 (°C)'),
							E('div', { 'class': 'zfan-form-desc' }, '5G 模组常态耐温高于 CPU 时可设负偏置（如 -8°C），避免 5G 轻微发热引发风扇偏吵')
						]),
						E('div', { 'class': 'zfan-form-ctrl' }, [ inpModemOffset ])
					])
				]),
				sensorMatrix,
				E('div', { 'style': 'margin-top:14px; display:flex; justify-content:flex-end;' }, [ btnSaveHw ])
			]),
			E('div', { 'class': 'zfan-card' }, [
				E('div', { 'class': 'zfan-sec-head' }, [
					E('div', { 'style': 'display:flex; align-items:center; gap:8px; flex-wrap:wrap;' }, [
						E('h3', { 'class': 'zfan-sec-title' }, '异常告警 Webhook 推送'),
						whStatusPill
					]),
					E('div', { 'class': 'zfan-actions' }, [ btnTestWh, btnSaveWh ])
				]),
				E('div', { 'class': 'zfan-form-list' }, [
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '启用高温守护 / 堵转异常推送'),
							E('div', { 'class': 'zfan-form-desc' }, '触发高温全速守护或风扇堵转异常时自动推送告警（每类 10 分钟冷却防刷屏）')
						]),
						E('div', { 'class': 'zfan-form-ctrl' }, [ swWhEnable.node ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '自动复用 FM350 5G 插件 Webhook'),
							E('div', { 'class': 'zfan-form-desc' }, '开启且下方独立 URL 留空时，自动沿用已配置的 FM350 飞书 / 企微 / Telegram / Bark 通道')
						]),
						E('div', { 'class': 'zfan-form-ctrl' }, [ swWhReuse.node ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '独立 Webhook 平台类型'),
							E('div', { 'class': 'zfan-form-desc' }, '填写独立地址时按所选平台构造 JSON 载荷')
						]),
						E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:220px;' }, [ selWhType ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '独立 Webhook URL（可选）'),
							E('div', { 'class': 'zfan-form-desc' }, '须以 http:// 或 https:// 开头；已保存 URL 脱敏显示，留空提交保持不变')
						]),
						E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:340px;' }, [ inpWhUrl, btnClearWhUrl ])
					]),
					E('div', { 'class': 'zfan-form-row' }, [
						E('div', { 'class': 'zfan-form-info' }, [
							E('div', { 'class': 'zfan-form-title' }, '独立密钥 / Telegram Chat ID（可选）'),
							E('div', { 'class': 'zfan-form-desc' }, '仅提交变更，不会在页面回显明文密钥')
						]),
						E('div', { 'class': 'zfan-form-ctrl', 'style': 'width:320px;' }, [ inpWhSecret, btnClearWhSecret ])
					])
				])
			]),
			E('div', { 'class': 'zfan-card' }, [
				E('div', { 'class': 'zfan-sec-head' }, [
					E('h3', { 'class': 'zfan-sec-title' }, '诊断日志与配置备份'),
					E('div', { 'class': 'zfan-actions' }, [
						selLogLevel, btnRefreshLogs, btnClearLogs, btnExportCfg, btnImportCfg, btnResetCfg
					])
				]),
				logPre
			])
		]);

		// =====================================================================
		// SHARED BEHAVIOR & RENDERERS
		// =====================================================================
		function markDirty() {
			draftDirty = true;
			saveBar.classList.add('is-dirty');
			saveStateText.textContent = '有未保存的策略更改（点击保存立即热生效，无需刷新页面）';
			btnDiscard.disabled = false;
		}

		function clearDirty() {
			draftDirty = false;
			saveBar.classList.remove('is-dirty');
			saveStateText.textContent = '当前配置已与设备同步';
			btnDiscard.disabled = true;
		}

		function switchTab(id) {
			activeTab = id;
			Object.keys(tabButtons).forEach(function(k) {
				tabButtons[k].classList.toggle('is-active', k === id);
			});
			cockpitPane.style.display = id === 'cockpit' ? 'flex' : 'none';
			curvePane.style.display = id === 'curve' ? 'flex' : 'none';
			hardwarePane.style.display = id === 'hardware' ? 'flex' : 'none';
			if (id === 'curve')
				renderCurveEditor();
			if (id === 'hardware')
				fetchLogs();
		}

		function updateSoftpwmVisibility() {
			var show = draft.driver === 'softpwm' ||
				(status.board && status.board.is_ap3000m_16g) ||
				(status.adapters || []).some(function(a) { return a.type === 'softpwm'; });
			softpwmExtraRow.style.display = show ? 'flex' : 'none';
		}

		function handleQuickMode(m) {
			if (m.id === 'custom') {
				sliderOpen = true;
				sliderBox.style.display = 'flex';
				syncSliderLabel();
				return;
			}
			if (m.mode === 'auto') {
				applyModeWithSafety('auto', -1);
			} else {
				sliderDuty = m.duty;
				rangeInput.value = String(m.duty);
				syncSliderLabel();
				applyModeWithSafety('manual', m.duty);
			}
		}

		function applyModeWithSafety(mode, duty) {
			if (busyAction)
				return;
			var exec = function() {
				busyAction = true;
				callSetMode(mode, mode === 'manual' ? duty : -1).then(function(r) {
					busyAction = false;
					if (!isRpcOk(r)) {
						showToast((r && r.error) || '切换风扇模式失败', 'err');
						return;
					}
					if (mode === 'auto') {
						sliderOpen = false;
						sliderBox.style.display = 'none';
						showToast('已切换为智能温控模式', 'ok');
					} else {
						sliderOpen = true;
						sliderBox.style.display = 'flex';
						showToast('已设定手动转速：' + dutyToPct(duty) + '% (PWM ' + duty + ')', 'ok');
					}
					if (r.status)
						applyStatus(r.status);
					setTimeout(refreshNow, 700);
				}).catch(function(e) {
					busyAction = false;
					showToast('调速请求失败：' + e, 'err');
				});
			};

			if (mode === 'manual' && duty === 0) {
				var crit = (status.config && status.config.temp_crit) || 95;
				showConfirmModal(
					'确认将风扇设为 0% 停转？',
					'风扇停转后设备散热能力会显著下降。若高温守护已启用，核心温度达到 ' + crit + '°C 时仍会强制接管并全速运转。',
					'确认停转',
					true
				).then(function(ok) { if (ok) exec(); });
				return;
			}
			exec();
		}

		function triggerTempOverride(ov) {
			if (busyAction)
				return;
			busyAction = true;
			callSetOverride(ov.duration, ov.duty, ov.label).then(function(r) {
				busyAction = false;
				if (!isRpcOk(r)) {
					showToast((r && r.error) || '启动临时定时调速失败', 'err');
					return;
				}
				showToast('已启动「' + ov.label + '」倒计时（' + dutyToPct(ov.duty) + '%），到期自动恢复原策略', 'ok');
				if (r.status)
					applyStatus(r.status);
				setTimeout(refreshNow, 700);
			}).catch(function(e) {
				busyAction = false;
				showToast('临时调速请求失败：' + e, 'err');
			});
		}

		function cancelTempOverride() {
			if (busyAction)
				return;
			busyAction = true;
			callSetOverride(0, 0, '').then(function(r) {
				busyAction = false;
				if (!isRpcOk(r)) {
					showToast((r && r.error) || '取消临时定时失败', 'err');
					return;
				}
				showToast('已取消临时定时调速，恢复原有温控策略', 'ok');
				if (r.status)
					applyStatus(r.status);
				setTimeout(refreshNow, 700);
			}).catch(function(e) {
				busyAction = false;
				showToast('取消临时调速异常：' + e, 'err');
			});
		}

		function saveDraftConfig() {
			if (busyAction)
				return;
			busyAction = true;
			btnSaveCurve.disabled = true;
			btnSaveHw.disabled = true;
			btnSaveWh.disabled = true;
			var payload = {
				enabled: !!draft.enabled,
				curve_mode: draft.curve_mode,
				preset: draft.preset,
				curve_points: clonePoints(draft.curve_points),
				driver: draft.driver,
				driver_path: draft.driver_path || '',
				fan_gpio: numOr(draft.fan_gpio, 540),
				fan_freq: numOr(draft.fan_freq, 15000),
				pwm_invert: !!draft.pwm_invert,
				min_spin_duty: numOr(draft.min_spin_duty, 0),
				poll_interval: numOr(draft.poll_interval, 5),
				hysteresis: numOr(draft.hysteresis, 0),
				min_hold: numOr(draft.min_hold, 0),
				ramp_step: numOr(draft.ramp_step, 0),
				temp_ema_alpha: numOr(draft.temp_ema_alpha, 0),
				kickstart_enable: !!draft.kickstart_enable,
				kickstart_duty: numOr(draft.kickstart_duty, 200),
				kickstart_sec: numOr(draft.kickstart_sec, 2),
				temp_crit: numOr(draft.temp_crit, 95),
				crit_guard: !!draft.crit_guard,
				fail_duty: numOr(draft.fail_duty, 255),
				fail_count: numOr(draft.fail_count, 3),
				stop_duty: numOr(draft.stop_duty, 64),
				agg_mode: draft.agg_mode === 'avg' ? 'avg' : 'max',
				modem_enable: !!draft.modem_enable,
				modem_temp_offset: numOr(draft.modem_temp_offset, 0),
				slow_interval: numOr(draft.slow_interval, 30),
				disabled_sensors: (draft.disabled_sensors || []).slice(),
				night_quiet_enable: !!draft.night_quiet_enable,
				night_start: numOr(draft.night_start, 0),
				night_end: numOr(draft.night_end, 0),
				night_max_duty: numOr(draft.night_max_duty, 128),
				webhook_enable: !!draft.webhook_enable,
				webhook_reuse_fm350: draft.webhook_reuse_fm350 !== false,
				webhook_type: draft.webhook_type || 'custom',
				log_level: numOr(draft.log_level, 0)
			};
			if (webhookUrlCleared) {
				payload.clear_webhook_url = true;
			} else if (webhookUrlDirty && (draft.webhook_url || '').trim().length > 0) {
				payload.webhook_url = (draft.webhook_url || '').trim();
			}
			if (webhookSecretCleared) {
				payload.clear_webhook_secret = true;
			} else if (webhookSecretDirty && (draft.webhook_secret || '').trim().length > 0) {
				payload.webhook_secret = (draft.webhook_secret || '').trim();
			}
			callSetConfig(payload).then(function(r) {
				busyAction = false;
				btnSaveCurve.disabled = false;
				btnSaveHw.disabled = false;
				btnSaveWh.disabled = false;
				if (!isRpcOk(r)) {
					showToast((r && r.error) || '配置校验失败', 'err');
					return;
				}
				webhookSecretDirty = false;
				webhookSecretCleared = false;
				webhookUrlDirty = false;
				webhookUrlCleared = false;
				clearDirty();
				if (r.status)
					applyStatus(r.status);
				showToast(r.restarted ? '配置已保存并已重启守护进程生效' : '配置已保存并热生效（零重载）', 'ok');
				setTimeout(refreshNow, 700);
			}).catch(function(e) {
				busyAction = false;
				btnSaveCurve.disabled = false;
				btnSaveHw.disabled = false;
				btnSaveWh.disabled = false;
				showToast('保存配置异常：' + e, 'err');
			});
		}

		function runServiceAction(action, msg) {
			if (busyAction)
				return;
			busyAction = true;
			showToast(msg, 'warn');
			callServiceAction(action).then(function(r) {
				busyAction = false;
				if (!isRpcOk(r)) {
					showToast((r && r.error) || '服务操作失败', 'err');
					return;
				}
				showToast('服务操作已完成 (' + action + ')', 'ok');
				if (r.status)
					applyStatus(r.status);
				setTimeout(refreshNow, 800);
			}).catch(function(e) {
				busyAction = false;
				showToast('服务操作异常：' + e, 'err');
			});
		}

		function fetchLogs() {
			callLogs(120).then(function(r) {
				if (r && Array.isArray(r.lines)) {
					logLines = r.lines;
					renderLogs();
				}
			}).catch(function() {});
		}

		function renderLogs() {
			logPre.textContent = logLines.length ? logLines.join('\n') : '暂无运行日志（当前日志等级仅记录错误或尚未发生事件）';
		}

		function renderPresets() {
			var presets = (status && status.presets) ? status.presets : DEFAULT_PRESETS;
			var keys = [ 'silent', 'balanced', 'performance' ];
			presetGrid.innerHTML = '';
			presetCards = {};

			keys.forEach(function(k) {
				var p = presets[k] || DEFAULT_PRESETS[k];
				var isAct = draft.preset === k;
				var card = E('button', {
					'class': 'zfan-preset-card' + (isAct ? ' is-active' : ''),
					'type': 'button'
				}, [
					E('div', { 'class': 'zfan-preset-head' }, [
						E('span', { 'class': 'zfan-preset-ico' }, [ buildPresetIconSvg(k) ]),
						E('div', { 'class': 'zfan-preset-title' }, p.name),
						isAct ? E('span', { 'class': 'zfan-preset-check' }, '✓ 当前') : E('span')
					]),
					E('div', { 'class': 'zfan-preset-desc' }, p.desc)
				]);
				card.addEventListener('click', function() {
					draft.preset = p.id;
					draft.curve_mode = p.curve_mode;
					draft.curve_points = clonePoints(p.curve_points);
					draft.hysteresis = p.hysteresis;
					draft.min_hold = p.min_hold;
					draft.kickstart_enable = !!p.kickstart_enable;
					markDirty();
					syncDraftToControls();
				});
				presetCards[k] = card;
				presetGrid.appendChild(card);
			});

			var customAct = draft.preset === 'custom';
			var customCard = E('div', {
				'class': 'zfan-preset-card' + (customAct ? ' is-active' : ''),
				'style': 'cursor:default;'
			}, [
				E('div', { 'class': 'zfan-preset-head' }, [
					E('span', { 'class': 'zfan-preset-ico' }, [ buildPresetIconSvg('custom') ]),
					E('div', { 'class': 'zfan-preset-title' }, '自定义曲线'),
					customAct ? E('span', { 'class': 'zfan-preset-check' }, '✓ 当前') : E('span')
				]),
				E('div', { 'class': 'zfan-preset-desc' }, '拖拽曲线节点或手动微调任意防抖参数自动进入自定义')
			]);
			presetCards.custom = customCard;
			presetGrid.appendChild(customCard);
		}

		function renderCurveEditor() {
			btnLinear.classList.toggle('is-active', draft.curve_mode === 'linear');
			btnStepped.classList.toggle('is-active', draft.curve_mode === 'stepped');
			renderPresets();

			var W = 680, H = 265;
			var pad = { l: 48, r: 22, t: 22, b: 36 };
			var pw = W - pad.l - pad.r;
			var ph = H - pad.t - pad.b;
			var tMin = 20, tMax = 105;

			function mapX(t) { return pad.l + ((clamp(t, tMin, tMax) - tMin) / (tMax - tMin)) * pw; }
			function mapY(d) { return pad.t + ph - (clamp(d, 0, 255) / 255) * ph; }
			function invX(px) { return Math.round(tMin + ((px - pad.l) / pw) * (tMax - tMin)); }
			function invY(py) { return Math.round(((pad.t + ph - py) / ph) * 255); }

			var pts = draft.curve_points || [];
			var svg = svgEl('svg', {
				'class': 'zfan-chart-svg',
				'viewBox': '0 0 ' + W + ' ' + H
			});

			// Gradient defs
			var defs = svgEl('defs', {}, [
				svgEl('linearGradient', { 'id': 'zfanCurveGrad', 'x1': '0', 'y1': '0', 'x2': '0', 'y2': '1' }, [
					svgEl('stop', { 'offset': '0%', 'stop-color': 'var(--zf-brand, #2563eb)', 'stop-opacity': '0.28' }),
					svgEl('stop', { 'offset': '100%', 'stop-color': 'var(--zf-brand, #2563eb)', 'stop-opacity': '0.02' })
				])
			]);
			svg.appendChild(defs);

			// Gridlines
			[ 0, 25, 50, 75, 100 ].forEach(function(pct) {
				var y = mapY(pct * 255 / 100);
				svg.appendChild(svgEl('line', {
					'x1': pad.l, 'y1': y, 'x2': W - pad.r, 'y2': y,
					'stroke': 'var(--zf-line, rgba(127,127,127,0.2))', 'stroke-width': '1'
				}));
				svg.appendChild(svgEl('text', {
					'x': pad.l - 8, 'y': y + 4, 'text-anchor': 'end',
					'font-size': '11', 'fill': 'var(--zf-muted, #888)'
				}, [ pct + '%' ]));
			});

			[ 20, 35, 50, 65, 80, 95 ].forEach(function(deg) {
				var x = mapX(deg);
				svg.appendChild(svgEl('line', {
					'x1': x, 'y1': pad.t, 'x2': x, 'y2': pad.t + ph,
					'stroke': 'var(--zf-line, rgba(127,127,127,0.14))', 'stroke-width': '1', 'stroke-dasharray': '3,4'
				}));
				svg.appendChild(svgEl('text', {
					'x': x, 'y': H - 12, 'text-anchor': 'middle',
					'font-size': '11', 'fill': 'var(--zf-muted, #888)'
				}, [ deg + '°C' ]));
			});

			// Hysteresis shaded corridor + dashed reference curve (shifted left by -hysteresis °C)
			var hys = clamp(numOr(draft.hysteresis, 0), 0, 20);
			var mainPath = buildCurvePathData(pts, draft.curve_mode, mapX, mapY, tMin, tMax);
			var hysAreaEl = null, hysLineEl = null;
			if (hys > 0 && pts.length >= 2) {
				var hysPts = pts.map(function(p) { return { t: Math.max(tMin, p.t - hys), d: p.d }; });
				var hysPath = buildCurvePathData(hysPts, draft.curve_mode, mapX, mapY, tMin, tMax);
				hysAreaEl = svgEl('path', {
					'd': hysPath.area,
					'fill': 'var(--zf-cool, #0ea5e9)',
					'opacity': '0.07'
				});
				hysLineEl = svgEl('path', {
					'd': hysPath.line,
					'fill': 'none',
					'stroke': 'var(--zf-cool, #0ea5e9)',
					'stroke-width': '1.6',
					'stroke-dasharray': '4,4',
					'opacity': '0.68'
				});
				svg.appendChild(hysAreaEl);
				svg.appendChild(hysLineEl);
			}

			// Main curve fill + stroke
			var mainAreaEl = svgEl('path', { 'd': mainPath.area, 'fill': 'url(#zfanCurveGrad)' });
			var mainLineEl = svgEl('path', {
				'd': mainPath.line,
				'fill': 'none',
				'stroke': 'var(--zf-brand, #2563eb)',
				'stroke-width': '2.8',
				'stroke-linejoin': 'round',
				'stroke-linecap': 'round'
			});
			svg.appendChild(mainAreaEl);
			svg.appendChild(mainLineEl);

			// Critical guard vertical line
			if (draft.crit_guard && draft.temp_crit >= tMin && draft.temp_crit <= tMax) {
				var cx = mapX(draft.temp_crit);
				svg.appendChild(svgEl('line', {
					'x1': cx, 'y1': pad.t, 'x2': cx, 'y2': pad.t + ph,
					'stroke': 'var(--zf-err, #dc2626)', 'stroke-width': '1.6', 'stroke-dasharray': '5,4'
				}));
				svg.appendChild(svgEl('text', {
					'x': cx - 5, 'y': pad.t + 13, 'text-anchor': 'end',
					'font-size': '11', 'font-weight': '600', 'fill': 'var(--zf-err, #dc2626)'
				}, [ '高温守护 ' + draft.temp_crit + '°C' ]));
			}

			// Night quiet ceiling shaded cap + horizontal line
			if (draft.night_quiet_enable) {
				var ny = mapY(clamp(numOr(draft.night_max_duty, 0), 0, 255));
				if (ny > pad.t) {
					svg.appendChild(svgEl('rect', {
						'x': pad.l, 'y': pad.t, 'width': pw, 'height': Math.max(0, ny - pad.t),
						'fill': '#8b5cf6', 'opacity': '0.07'
					}));
				}
				svg.appendChild(svgEl('line', {
					'x1': pad.l, 'y1': ny, 'x2': W - pad.r, 'y2': ny,
					'stroke': '#8b5cf6', 'stroke-width': '1.5', 'stroke-dasharray': '6,4', 'opacity': '0.88'
				}));
				svg.appendChild(svgEl('text', {
					'x': W - pad.r - 4, 'y': Math.max(pad.t + 12, ny - 5), 'text-anchor': 'end',
					'font-size': '10.5', 'font-weight': '600', 'fill': '#8b5cf6'
				}, [ '夜间上限 ' + dutyToPct(draft.night_max_duty) + '%' ]));
			}

			// Secondary thermal source marker (FM350 5G modem vs CPU dual-source visibility)
			var sensorsList = (status && status.thermal && Array.isArray(status.thermal.sensors)) ? status.thermal.sensors : [];
			var cpuSens = null, modemSens = null;
			sensorsList.forEach(function(s) {
				if (!s || !s.valid || s.temp_c == null) return;
				var idL = String(s.id || '').toLowerCase();
				var cat = String(s.category || '').toLowerCase();
				if (cat === 'modem' || idL.indexOf('modem') >= 0 || idL.indexOf('fm350') >= 0) {
					if (!modemSens || s.temp_c > modemSens.temp_c) modemSens = s;
				} else if (!cpuSens || s.temp_c > cpuSens.temp_c) {
					cpuSens = s;
				}
			});
			var secondarySens = (cpuSens && modemSens)
				? (status.thermal.dominant_id === modemSens.id ? cpuSens : modemSens)
				: null;
			if (secondarySens) {
				var sx = mapX(secondarySens.temp_c);
				svg.appendChild(svgEl('line', {
					'x1': sx, 'y1': pad.t, 'x2': sx, 'y2': pad.t + ph,
					'stroke': '#14b8a6', 'stroke-width': '1.3', 'stroke-dasharray': '3,3', 'opacity': '0.78'
				}));
				svg.appendChild(svgEl('text', {
					'x': sx + 4, 'y': pad.t + ph - 6, 'text-anchor': sx > W - 120 ? 'end' : 'start',
					'font-size': '10.5', 'font-weight': '600', 'fill': '#14b8a6'
				}, [ (secondarySens === modemSens ? '5G ' : 'CPU ') + Number(secondarySens.temp_c).toFixed(1) + '°C' ]));
			}

			// Live operating point overlay (dot on curve + non-overlapping top-left pill)
			var peakT = status && status.thermal ? status.thermal.peak_temp : null;
			var liveD = status && status.fan ? status.fan.duty : null;
			if (peakT !== null && peakT !== undefined && liveD !== null && liveD !== undefined) {
				var ox = mapX(peakT);
				var oy = mapY(liveD);
				svg.appendChild(svgEl('circle', {
					'cx': ox, 'cy': oy, 'r': '10',
					'fill': '#f97316', 'opacity': '0.22'
				}));
				svg.appendChild(svgEl('circle', {
					'cx': ox, 'cy': oy, 'r': '5',
					'fill': '#f97316', 'stroke': '#fff', 'stroke-width': '2'
				}));
				svg.appendChild(svgEl('circle', {
					'cx': pad.l + 12, 'cy': pad.t + 10, 'r': '4',
					'fill': '#f97316'
				}));
				svg.appendChild(svgEl('text', {
					'x': pad.l + 21,
					'y': pad.t + 14,
					'font-size': '11', 'font-weight': '700', 'fill': '#f97316'
				}, [ '当前工况 ' + Number(peakT).toFixed(1) + '°C · ' + dutyToPct(liveD) + '%' ]));
			}

			// Draggable control point handles
			pts.forEach(function(p, idx) {
				var gx = mapX(p.t);
				var gy = mapY(p.d);
				var handle = svgEl('circle', {
					'class': 'zfan-curve-handle',
					'cx': gx, 'cy': gy, 'r': '7',
					'fill': 'var(--zf-brand, #2563eb)',
					'stroke': '#fff',
					'stroke-width': '2.2'
				});
				var label = svgEl('text', {
					'x': gx, 'y': gy - 12, 'text-anchor': 'middle',
					'font-size': '11', 'font-weight': '700', 'fill': 'var(--zf-fg, inherit)'
				}, [ p.t + '°C/' + dutyToPct(p.d) + '%' ]);

				handle.addEventListener('pointerdown', function(ev) {
					ev.preventDefault();
					curveDragging = true;
					if (handle.setPointerCapture)
						handle.setPointerCapture(ev.pointerId);

					function onMove(mv) {
						var rect = svg.getBoundingClientRect();
						var sx = ((mv.clientX - rect.left) / rect.width) * W;
						var sy = ((mv.clientY - rect.top) / rect.height) * H;
						var minT = idx > 0 ? (pts[idx - 1].t + 2) : 20;
						var maxT = idx < pts.length - 1 ? (pts[idx + 1].t - 2) : 100;
						var minD = idx > 0 ? pts[idx - 1].d : 0;
						var maxD = idx < pts.length - 1 ? pts[idx + 1].d : 255;
						pts[idx].t = clamp(invX(sx), minT, maxT);
						pts[idx].d = clamp(invY(sy), minD, maxD);
						draft.preset = 'custom';
						markDirty();
						// Update SVG geometry in place without destroying DOM mid-drag
						var nx = mapX(pts[idx].t);
						var ny2 = mapY(pts[idx].d);
						handle.setAttribute('cx', nx);
						handle.setAttribute('cy', ny2);
						label.setAttribute('x', nx);
						label.setAttribute('y', ny2 - 12);
						label.textContent = pts[idx].t + '°C/' + dutyToPct(pts[idx].d) + '%';
						var mp = buildCurvePathData(pts, draft.curve_mode, mapX, mapY, tMin, tMax);
						mainAreaEl.setAttribute('d', mp.area);
						mainLineEl.setAttribute('d', mp.line);
						if (hysAreaEl && hysLineEl && hys > 0 && pts.length >= 2) {
							var hp = buildCurvePathData(pts.map(function(pt) { return { t: Math.max(tMin, pt.t - hys), d: pt.d }; }), draft.curve_mode, mapX, mapY, tMin, tMax);
							hysAreaEl.setAttribute('d', hp.area);
							hysLineEl.setAttribute('d', hp.line);
						}
					}
					function onUp() {
						curveDragging = false;
						window.removeEventListener('pointermove', onMove);
						window.removeEventListener('pointerup', onUp);
						window.removeEventListener('pointercancel', onUp);
						renderCurveEditor();
					}
					window.addEventListener('pointermove', onMove);
					window.addEventListener('pointerup', onUp);
					window.addEventListener('pointercancel', onUp);
				});

				svg.appendChild(handle);
				svg.appendChild(label);
			});

			curveCanvas.innerHTML = '';
			curveCanvas.appendChild(svg);

			// Synchronized numeric point rows
			pointsList.innerHTML = '';
			pts.forEach(function(p, idx) {
				var tIn = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '120', 'value': String(p.t) });
				var dIn = E('input', { 'class': 'zfan-input', 'type': 'number', 'min': '0', 'max': '255', 'value': String(p.d) });
				var pctBadge = E('span', { 'class': 'zfan-pill' }, dutyToPct(p.d) + '%');

				tIn.addEventListener('change', function() {
					var v = parseInt(tIn.value, 10);
					if (isNaN(v))
						return;
					var minT = idx > 0 ? (pts[idx - 1].t + 1) : 0;
					var maxT = idx < pts.length - 1 ? (pts[idx + 1].t - 1) : 120;
					pts[idx].t = clamp(v, minT, maxT);
					draft.preset = 'custom';
					markDirty();
					renderCurveEditor();
				});
				dIn.addEventListener('change', function() {
					var v = parseInt(dIn.value, 10);
					if (isNaN(v))
						return;
					var minD = idx > 0 ? pts[idx - 1].d : 0;
					var maxD = idx < pts.length - 1 ? pts[idx + 1].d : 255;
					pts[idx].d = clamp(v, minD, maxD);
					draft.preset = 'custom';
					markDirty();
					renderCurveEditor();
				});

				var delBtn = E('button', {
					'class': 'zfan-btn zfan-btn-danger zfan-btn-sm',
					'type': 'button',
					'disabled': pts.length <= 2 ? '' : null
				}, '删除');
				delBtn.addEventListener('click', function() {
					if (pts.length <= 2)
						return;
					pts.splice(idx, 1);
					draft.preset = 'custom';
					markDirty();
					renderCurveEditor();
				});

				pointsList.appendChild(E('div', { 'class': 'zfan-point-row' }, [
					E('span', { 'class': 'zfan-point-tag' }, idx === 0 ? '起点 #' + (idx + 1) : (idx === pts.length - 1 ? '满载 #' + (idx + 1) : '拐点 #' + (idx + 1))),
					E('label', { 'class': 'zfan-field-inline' }, [ E('span', {}, '温度°C'), tIn ]),
					E('label', { 'class': 'zfan-field-inline' }, [ E('span', {}, 'PWM'), dIn ]),
					pctBadge,
					delBtn
				]));
			});

			btnAddPoint.disabled = pts.length >= 6;
		}

		function renderTrendChart() {
			var pts = historyData || [];
			var temps = [];
			pts.forEach(function(p) {
				if (p[1] !== null && p[1] !== undefined)
					temps.push(p[1] / 10.0);
			});

			if (temps.length > 0) {
				var peak = Math.max.apply(null, temps);
				var sum = temps.reduce(function(a, b) { return a + b; }, 0);
				kpiPeakEl.textContent = peak.toFixed(1) + '°C';
				kpiAvgEl.textContent = (sum / temps.length).toFixed(1) + '°C';
			} else {
				kpiPeakEl.textContent = status.thermal && status.thermal.peak_temp != null ? fmtTemp(status.thermal.peak_temp) : '—';
				kpiAvgEl.textContent = '—';
			}
			kpiDutyEl.textContent = (status.fan && status.fan.pct != null) ? (status.fan.pct + '%') : '—';
			if (pts.length >= 2) {
				var spanSec = Math.max(0, pts[pts.length - 1][0] - pts[0][0]);
				kpiSpanEl.textContent = fmtUptime(spanSec) + ' (' + pts.length + '点)';
			} else {
				kpiSpanEl.textContent = pts.length + ' 点';
			}

			var W = 680, H = 215;
			var pad = { l: 44, r: 44, t: 18, b: 30 };
			var pw = W - pad.l - pad.r;
			var ph = H - pad.t - pad.b;

			var tLo = 25, tHi = 95;
			if (temps.length > 0) {
				tLo = Math.max(10, Math.floor((Math.min.apply(null, temps) - 8) / 5) * 5);
				tHi = Math.min(110, Math.ceil((Math.max.apply(null, temps) + 8) / 5) * 5);
				if (tHi - tLo < 20)
					tHi = tLo + 20;
			}

			var svg = svgEl('svg', { 'class': 'zfan-chart-svg', 'viewBox': '0 0 ' + W + ' ' + H });
			svg.appendChild(svgEl('defs', {}, [
				svgEl('linearGradient', { 'id': 'zfanTempGrad', 'x1': '0', 'y1': '0', 'x2': '0', 'y2': '1' }, [
					svgEl('stop', { 'offset': '0%', 'stop-color': '#f97316', 'stop-opacity': '0.24' }),
					svgEl('stop', { 'offset': '100%', 'stop-color': '#f97316', 'stop-opacity': '0.01' })
				])
			]));

			for (var g = 0; g <= 4; g++) {
				var gy = pad.t + (ph * g / 4);
				var degLbl = Math.round(tHi - ((tHi - tLo) * g / 4));
				var pctLbl = 100 - g * 25;
				svg.appendChild(svgEl('line', {
					'x1': pad.l, 'y1': gy, 'x2': W - pad.r, 'y2': gy,
					'stroke': 'var(--zf-line, rgba(127,127,127,0.2))', 'stroke-width': '1'
				}));
				svg.appendChild(svgEl('text', {
					'x': pad.l - 6, 'y': gy + 4, 'text-anchor': 'end', 'font-size': '10.5', 'fill': '#f97316'
				}, [ degLbl + '°' ]));
				svg.appendChild(svgEl('text', {
					'x': W - pad.r + 6, 'y': gy + 4, 'text-anchor': 'start', 'font-size': '10.5', 'fill': 'var(--zf-brand, #2563eb)'
				}, [ pctLbl + '%' ]));
			}

			if (pts.length === 0) {
				svg.appendChild(svgEl('text', {
					'x': W / 2, 'y': H / 2, 'text-anchor': 'middle', 'font-size': '13', 'fill': 'var(--zf-muted, #888)'
				}, [ '守护进程启动后将自动持续记录历史趋势' ]));
			} else {
				var mapIdxX = function(i) {
					return pts.length === 1 ? (pad.l + pw / 2) : (pad.l + (i / (pts.length - 1)) * pw);
				};
				var mapTY = function(t) { return pad.t + ph - ((clamp(t, tLo, tHi) - tLo) / (tHi - tLo)) * ph; };
				var mapDY = function(d) { return pad.t + ph - (clamp(d, 0, 255) / 255) * ph; };

				var tSegs = [], tFirstX = null, tLastX = null, tSinglePt = null;
				var dSegs = [], dSinglePt = null;
				pts.forEach(function(p, i) {
					var x = mapIdxX(i);
					if (p[1] !== null && p[1] !== undefined) {
						var ty = mapTY(p[1] / 10.0);
						tSegs.push((tSegs.length === 0 ? 'M ' : 'L ') + x.toFixed(1) + ' ' + ty.toFixed(1));
						if (tFirstX === null) tFirstX = x;
						tLastX = x;
						tSinglePt = { x: x, y: ty };
					}
					if (p[2] !== null && p[2] !== undefined) {
						var dy = mapDY(p[2]);
						dSegs.push((dSegs.length === 0 ? 'M ' : 'L ') + x.toFixed(1) + ' ' + dy.toFixed(1));
						dSinglePt = { x: x, y: dy };
					}
				});

				if (tSegs.length >= 2) {
					var tLine = tSegs.join(' ');
					var tArea = tLine + ' L ' + tLastX.toFixed(1) + ' ' + (pad.t + ph) + ' L ' + tFirstX.toFixed(1) + ' ' + (pad.t + ph) + ' Z';
					svg.appendChild(svgEl('path', { 'd': tArea, 'fill': 'url(#zfanTempGrad)' }));
					svg.appendChild(svgEl('path', { 'd': tLine, 'fill': 'none', 'stroke': '#f97316', 'stroke-width': '2.3', 'stroke-linejoin': 'round' }));
				} else if (tSegs.length === 1 && tSinglePt) {
					svg.appendChild(svgEl('circle', { 'cx': tSinglePt.x, 'cy': tSinglePt.y, 'r': '4', 'fill': '#f97316' }));
				}

				if (dSegs.length >= 2) {
					svg.appendChild(svgEl('path', {
						'd': dSegs.join(' '), 'fill': 'none',
						'stroke': 'var(--zf-brand, #2563eb)', 'stroke-width': '2', 'stroke-dasharray': '5,3', 'stroke-linejoin': 'round'
					}));
				} else if (dSegs.length === 1 && dSinglePt) {
					svg.appendChild(svgEl('circle', { 'cx': dSinglePt.x, 'cy': dSinglePt.y, 'r': '4', 'fill': 'var(--zf-brand, #2563eb)' }));
				}

				// X-axis time ticks
				var tickIdxs = pts.length === 1 ? [ 0 ] : [ 0, Math.floor((pts.length - 1) / 2), pts.length - 1 ];
				tickIdxs.forEach(function(idx) {
					svg.appendChild(svgEl('text', {
						'x': mapIdxX(idx), 'y': H - 8, 'text-anchor': 'middle', 'font-size': '10.5', 'fill': 'var(--zf-muted, #888)'
					}, [ fmtClock(pts[idx][0]) ]));
				});

				// Hover crosshair
				var crossLine = svgEl('line', {
					'x1': '0', 'y1': pad.t, 'x2': '0', 'y2': pad.t + ph,
					'stroke': 'var(--zf-muted, #888)', 'stroke-width': '1', 'stroke-dasharray': '3,3', 'style': 'display:none;'
				});
				svg.appendChild(crossLine);

				var overlay = svgEl('rect', {
					'x': pad.l, 'y': pad.t, 'width': pw, 'height': ph,
					'fill': 'transparent', 'style': 'cursor:crosshair;'
				});
				overlay.addEventListener('pointermove', function(ev) {
					var rect = svg.getBoundingClientRect();
					var rx = ((ev.clientX - rect.left) / rect.width) * W;
					var ratio = clamp((rx - pad.l) / pw, 0, 1);
					var idx = Math.round(ratio * (pts.length - 1));
					var p = pts[idx];
					if (!p)
						return;
					var cx = mapIdxX(idx);
					crossLine.setAttribute('x1', cx);
					crossLine.setAttribute('x2', cx);
					crossLine.style.display = '';
					var tStr = p[1] != null ? (p[1] / 10.0).toFixed(1) + '°C' : '—';
					var dStr = p[2] != null ? (dutyToPct(p[2]) + '% (PWM ' + p[2] + ')') : '—';
					var rpmStr = p[3] != null ? (' · ' + p[3] + ' RPM') : '';
					trendTooltip.textContent = fmtClock(p[0]) + '  |  ' + tStr + '  |  ' + dStr + rpmStr;
					trendTooltip.className = 'zfan-tooltip is-show';
					var leftPx = clamp(ev.clientX - rect.left + 12, 8, Math.max(8, rect.width - 240));
					trendTooltip.style.left = leftPx + 'px';
					trendTooltip.style.top = '10px';
				});
				overlay.addEventListener('pointerleave', function() {
					crossLine.style.display = 'none';
					trendTooltip.className = 'zfan-tooltip';
				});
				svg.appendChild(overlay);
			}

			while (trendHost.firstChild && trendHost.firstChild !== trendTooltip)
				trendHost.removeChild(trendHost.firstChild);
			trendHost.insertBefore(svg, trendTooltip);
		}

		function renderSensors(thermal, sampleTs) {
			var list = (thermal && Array.isArray(thermal.sensors)) ? thermal.sensors : [];
			var isNewSample = !sampleTs || sampleTs !== lastSensorSampleTs;
			if (sampleTs)
				lastSensorSampleTs = sampleTs;
			sensorSummarySub.textContent = '共探测 ' + list.length + ' 路传感器 · ' + (thermal ? (thermal.active_count || 0) : 0) + ' 路参与仲裁';
			sensorGrid.innerHTML = '';

			if (list.length === 0) {
				sensorGrid.appendChild(E('div', { 'class': 'zfan-sec-sub' }, '未探测到温度传感器节点'));
			} else {
				list.forEach(function(s) {
					var lvl = tempLevelClass(s.temp_c, s.valid);
					var badgeText = s.is_dominant ? '主热源' : (s.active ? '参与仲裁' : (!s.valid ? '读数异常' : '已排除'));
					var badgeCls = s.is_dominant ? 'zfan-pill is-brand' : (s.active ? 'zfan-pill is-ok' : (!s.valid ? 'zfan-pill is-warn' : 'zfan-pill'));
					var barPct = (s.valid && s.temp_c != null) ? clamp(Math.round((s.temp_c - 20) * 100 / 80), 4, 100) : 0;
					var barColor = lvl === 'is-err' ? 'var(--zf-err)' : (lvl === 'is-hot' ? 'var(--zf-hot)' : (lvl === 'is-warn' ? 'var(--zf-warn)' : 'var(--zf-brand)'));
					var trendNode = null;
					if (s.valid && s.temp_c != null) {
						var hist = sensorTempHist[s.id];
						if (!hist) {
							hist = [];
							sensorTempHist[s.id] = hist;
						}
						if (isNewSample || hist.length === 0) {
							hist.push(Number(s.temp_c));
							if (hist.length > 5)
								hist.shift();
						}
						if (hist.length >= 2) {
							var diffT = Number(s.temp_c) - hist[0];
							if (diffT >= 0.4)
								trendNode = E('span', { 'class': 'zfan-trend is-up', 'title': '近期升温 +' + diffT.toFixed(1) + '°C' }, '↑ +' + diffT.toFixed(1) + '°');
							else if (diffT <= -0.4)
								trendNode = E('span', { 'class': 'zfan-trend is-down', 'title': '近期降温 ' + diffT.toFixed(1) + '°C' }, '↓ ' + diffT.toFixed(1) + '°');
							else
								trendNode = E('span', { 'class': 'zfan-trend is-flat', 'title': '近期温度平稳' }, '→');
						}
					}

					sensorGrid.appendChild(E('div', {
						'class': 'zfan-sensor-card' + (s.is_dominant ? ' is-dominant' : '') + (!s.active ? ' is-muted' : '')
					}, [
						E('div', { 'class': 'zfan-sensor-top' }, [
							E('span', { 'class': 'zfan-sensor-name', 'title': s.name }, [
								s.is_dominant ? E('span', { 'class': 'zfan-dom-dot' }) : null,
								s.name
							]),
							E('span', { 'class': badgeCls }, badgeText)
						]),
						E('div', { 'class': 'zfan-sensor-temp ' + lvl }, [
							fmtTemp(s.temp_c),
							trendNode
						]),
						E('div', { 'class': 'zfan-bar-track' }, [
							E('div', { 'class': 'zfan-bar-fill', 'style': 'width:' + barPct + '%; background:' + barColor + ';' })
						]),
						E('div', { 'class': 'zfan-sensor-foot', 'title': s.reason || s.path }, s.reason || s.path)
					]));
				});
			}

			// Tab 3 Sensor Arbitration Matrix
			sensorMatrix.innerHTML = '';
			var disSet = {};
			(draft.disabled_sensors || []).forEach(function(id) { disSet[id] = true; });
			list.forEach(function(s) {
				var sw = makeSwitch(!disSet[s.id], function(checked) {
					var arr = (draft.disabled_sensors || []).filter(function(x) { return x !== s.id; });
					if (!checked)
						arr.push(s.id);
					draft.disabled_sensors = arr;
					markDirty();
				});
				sensorMatrix.appendChild(E('div', { 'class': 'zfan-matrix-row' }, [
					E('div', { 'class': 'zfan-matrix-meta' }, [
						E('div', { 'style': 'display:flex; align-items:center; gap:8px; flex-wrap:wrap;' }, [
							E('strong', { 'style': 'font-size:13px;' }, s.name),
							E('span', { 'class': 'zfan-pill' }, fmtTemp(s.temp_c)),
							!s.valid ? E('span', { 'class': 'zfan-pill is-warn' }, s.reason || '读数异常') : null
						]),
						E('div', { 'class': 'zfan-matrix-path' }, s.id + ' · ' + s.path)
					]),
					sw.node
				]));
			});
		}

		function ensureSelectOption(sel, val, label) {
			var sVal = String(val);
			var opts = sel.children || [];
			var found = opts.some(function(o) { return String(o.value) === sVal; });
			if (!found)
				sel.appendChild(E('option', { 'value': sVal }, label));
			sel.value = sVal;
		}

		function syncDraftToControls() {
			inpPoll.value = String(draft.poll_interval ?? 5);
			inpHys.value = String(draft.hysteresis ?? 4);
			inpHold.value = String(draft.min_hold ?? 60);
			ensureSelectOption(selRampStep, draft.ramp_step ?? 0, '自定义 (' + (draft.ramp_step ?? 0) + '/轮)');
			ensureSelectOption(selEmaAlpha, draft.temp_ema_alpha ?? 0, '自定义 (α=' + ((draft.temp_ema_alpha ?? 0) / 100).toFixed(2) + ')');
			swKick.input.checked = !!draft.kickstart_enable;
			inpKickDuty.value = String(draft.kickstart_duty ?? 200);
			inpKickSec.value = String(draft.kickstart_sec ?? 2);
			inpMinSpin.value = String(draft.min_spin_duty ?? 0);
			swPwmInvert.input.checked = !!draft.pwm_invert;
			swCrit.input.checked = !!draft.crit_guard;
			inpCritTemp.value = String(draft.temp_crit ?? 95);
			inpFailDuty.value = String(draft.fail_duty ?? 255);
			inpFailCount.value = String(draft.fail_count ?? 3);
			inpStopDuty.value = String(draft.stop_duty ?? 64);
			swNight.input.checked = !!draft.night_quiet_enable;
			inpNightStart.value = String(draft.night_start ?? 23);
			inpNightEnd.value = String(draft.night_end ?? 7);
			inpNightMax.value = String(draft.night_max_duty ?? 128);
			swEnabled.input.checked = draft.enabled !== false;
			selDriver.value = draft.driver || 'auto';
			inpGpio.value = String(draft.fan_gpio ?? 540);
			inpFreq.value = String(draft.fan_freq ?? 15000);
			swModem.input.checked = draft.modem_enable !== false;
			inpSlowInt.value = String(draft.slow_interval ?? 30);
			inpModemOffset.value = String(draft.modem_temp_offset ?? 0);
			selAggMode.value = draft.agg_mode === 'avg' ? 'avg' : 'max';
			swWhEnable.input.checked = !!draft.webhook_enable;
			swWhReuse.input.checked = draft.webhook_reuse_fm350 !== false;
			selWhType.value = draft.webhook_type || 'custom';
			if (!webhookUrlDirty && !webhookUrlCleared) {
				inpWhUrl.value = '';
				inpWhUrl.setAttribute('placeholder', draft.webhook_url_set
					? ((draft.webhook_url_masked || '已保存 Webhook URL') + '（留空保持不变）')
					: 'https://...（留空且开启复用时自动读取 FM350 Webhook）');
			}
			if (!webhookSecretDirty && !webhookSecretCleared) {
				inpWhSecret.value = '';
				inpWhSecret.setAttribute('placeholder', draft.webhook_secret_set
					? '已保存密钥（留空保持不变）'
					: '可选 · 飞书签名密钥 / Custom Bearer / Telegram Chat ID');
			}
			selLogLevel.value = String(draft.log_level ?? 1);
			updateSoftpwmVisibility();
			renderCurveEditor();
		}

		function applyStatus(st) {
			if (!st)
				return;
			status = st;
			var fan = st.fan || {};
			var thermal = st.thermal || {};
			var cfg = st.config || {};
			var board = st.board || {};

			versionPill.textContent = 'v' + (st.version || '1.0.0') + (board.model ? (' · ' + board.model) : '');

			// Warnings
			warningsBox.innerHTML = '';
			if (fan.crit_active) {
				warningsBox.appendChild(E('div', { 'class': 'zfan-banner is-err' }, '高温安全守护已触发：风扇正强制满速散热，请检查设备风道与环境温度！'));
			}
			if (fan.stall_detected) {
				warningsBox.appendChild(E('div', { 'class': 'zfan-banner is-err' }, '风扇疑似堵转或停转：当前 PWM 已输出但测速读数为 0 RPM，请检查扇叶与供电线！'));
			}
			(st.warnings || []).forEach(function(w) {
				warningsBox.appendChild(E('div', { 'class': 'zfan-banner' }, w));
			});

			// Hero rotor & metrics
			var pct = fan.pct;
			bigPctEl.textContent = pct !== null && pct !== undefined ? (pct + '%') : '—';
			pwmSubEl.textContent = 'PWM ' + (fan.duty !== null && fan.duty !== undefined ? fan.duty : '—') + '/255';
			if (fan.rpm !== null && fan.rpm !== undefined) {
				rpmPillEl.textContent = fan.rpm + ' RPM';
				rpmPillEl.style.display = '';
			} else {
				rpmPillEl.style.display = 'none';
			}

			var tHue = (thermal.peak_temp !== null && thermal.peak_temp !== undefined) ? tempLevelClass(thermal.peak_temp, true) : 'is-cool';
			heroCard.className = 'zfan-card zfan-hero ' + (fan.crit_active ? 'is-err' : tHue);
			rotorRing.className = 'zfan-rotor-ring ' + (fan.crit_active ? 'is-hot' : (!pct ? 'is-idle' : ('is-spinning ' + tHue)));
			var gaugePct = clamp(pct || 0, 0, 100);
			gaugeRing.arc.setAttribute('stroke-dashoffset', (gaugeRing.circ * (1 - gaugePct / 100)).toFixed(2));
			if (!pct || pct <= 0) {
				rotorSvg.classList.add('is-stopped');
			} else {
				rotorSvg.classList.remove('is-stopped');
				var dur = Math.max(0.42, 4.2 - (pct / 100) * 3.75);
				rotorSvg.style.setProperty('--zf-spin-dur', dur.toFixed(2) + 's');
			}

			if (thermal.peak_temp !== null && thermal.peak_temp !== undefined) {
				var tCls = tempLevelClass(thermal.peak_temp, true);
				tempPillEl.textContent = (thermal.dominant_name ? (thermal.dominant_name + ' · ') : '最高 ') + fmtTemp(thermal.peak_temp);
				tempPillEl.className = 'zfan-pill ' + (tCls === 'is-err' ? 'is-err' : (tCls === 'is-hot' ? 'is-hot' : (tCls === 'is-warn' ? 'is-warn' : 'is-ok')));
			} else {
				tempPillEl.textContent = '无有效温度源';
				tempPillEl.className = 'zfan-pill is-warn';
			}

			if (st.daemon_running) {
				daemonPillEl.textContent = '运行中 · ' + fmtUptime(st.daemon_uptime);
				daemonPillEl.className = 'zfan-pill is-ok';
			} else {
				daemonPillEl.textContent = '守护未运行';
				daemonPillEl.className = 'zfan-pill is-err';
			}

			if (fan.selftest_remaining > 0) {
				guardPillEl.textContent = '硬件自检中 ' + fan.selftest_remaining + 's';
				guardPillEl.className = 'zfan-pill is-brand';
			} else if (fan.crit_active) {
				guardPillEl.textContent = '高温守护已接管';
				guardPillEl.className = 'zfan-pill is-err';
			} else if (cfg.crit_guard) {
				guardPillEl.textContent = '高温守护 ≥' + (cfg.temp_crit || 95) + '°C';
				guardPillEl.className = 'zfan-pill';
			} else {
				guardPillEl.textContent = '高温守护已关闭';
				guardPillEl.className = 'zfan-pill is-warn';
			}

			if (fan.override_active && fan.override_remaining > 0) {
				var ovLbl = fan.override_label || '临时调速';
				var ovRemStr = fmtCountdown(fan.override_remaining);
				overridePillEl.textContent = '⏱ ' + ovLbl + ' · 剩余 ' + ovRemStr;
				overridePillEl.className = 'zfan-pill ' + ((fan.override_duty != null && fan.override_duty >= 200) ? 'is-hot' : 'is-brand');
				overridePillEl.style.display = '';
				overrideBar.classList.add('is-active');
				overrideStatusEl.textContent = '⏱ ' + ovLbl + '倒计时中 · 剩余 ' + ovRemStr + '（PWM ' + (fan.override_duty != null ? fan.override_duty : '—') + '，到期自动恢复）';
				btnCancelOverride.style.display = '';
			} else {
				overridePillEl.style.display = 'none';
				overrideBar.classList.remove('is-active');
				overrideStatusEl.textContent = '临时定时（不改配置，到期自动恢复）：';
				btnCancelOverride.style.display = 'none';
			}
			TEMP_OVERRIDES.forEach(function(ov) {
				var btn = overrideBtns[ov.id];
				if (!btn)
					return;
				btn.disabled = !st.daemon_running;
				btn.classList.toggle('zfan-btn-primary', !!(fan.override_active && fan.override_label === ov.label));
			});

			if (fan.night_quiet_active) {
				nightPillEl.textContent = '夜间静音 ≤' + dutyToPct(cfg.night_max_duty) + '%';
				nightPillEl.style.display = '';
			} else if (cfg.night_quiet_enable) {
				nightPillEl.textContent = '夜间静音待命 (' + cfg.night_start + ':00-' + cfg.night_end + ':00)';
				nightPillEl.style.display = '';
			} else {
				nightPillEl.style.display = 'none';
			}

			reasonEl.textContent = fan.reason || '等待温控周期更新…';

			// Quick mode highlight
			var matchedPresetDuty = false;
			QUICK_MODES.forEach(function(m) {
				var isAct = false;
				if (m.mode === 'auto' && cfg.mode === 'auto') {
					isAct = true;
				} else if (m.mode === 'manual' && cfg.mode === 'manual' && Number(cfg.manual_duty) === m.duty) {
					isAct = true;
					matchedPresetDuty = true;
				}
				modeBtns[m.id].classList.toggle('is-active', isAct);
			});
			modeBtns.custom.classList.toggle('is-active', cfg.mode === 'manual' && !matchedPresetDuty);

			if (!sliderDragging && cfg.manual_duty !== undefined) {
				sliderDuty = Number(cfg.manual_duty);
				rangeInput.value = String(sliderDuty);
				syncSliderLabel();
			}

			// Hardware tab info
			kvBoard.textContent = (board.model || 'Unknown') + ' (' + (board.board_name || 'generic') + ')';
			var act = st.active_adapter;
			kvDriver.textContent = act ? (act.type_label + ' · ' + act.name) : '未探测到风扇接口';
			kvPath.textContent = act ? (act.path + (act.writable ? ' (可写)' : ' (只读)')) : '—';
			kvTach.textContent = (act && act.rpm_path) ? ('支持 · ' + act.rpm_path) : '无测速针脚（仅显示真实 PWM）';

			btnSvcToggle.textContent = st.daemon_running ? '停止服务' : '启动服务';
			btnSelftest.disabled = !st.daemon_running || fan.selftest_remaining > 0;
			btnSelftest.textContent = fan.selftest_remaining > 0 ? ('自检中 (' + fan.selftest_remaining + 's)…') : '5 秒满速硬件自检';
			spinTestBtns.forEach(function(b) { b.disabled = !st.daemon_running || fan.selftest_remaining > 0; });

			// Populate adapter dropdown options cleanly
			var curSelPath = draftDirty ? draft.driver_path : (cfg.driver_path || '');
			selAdapterPath.innerHTML = '';
			selAdapterPath.appendChild(E('option', { 'value': '' }, '按驱动类型自动选择'));
			(st.adapters || []).forEach(function(a) {
				selAdapterPath.appendChild(E('option', { 'value': a.path }, '[' + a.type + '] ' + a.name + ' · ' + a.path));
			});
			selAdapterPath.value = curSelPath;

			var activeEl = (typeof document !== 'undefined') ? document.activeElement : null;
			var isEditingControl = !!(activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'SELECT' || activeEl.tagName === 'TEXTAREA'));
			if (!draftDirty && !isEditingControl && !curveDragging) {
				draft = cloneConfig(cfg);
				clearDirty();
				syncDraftToControls();
			} else if (activeTab === 'curve' && !curveDragging && !isEditingControl) {
				// Keep live dot updated when not actively dragging or editing curve controls
				renderCurveEditor();
			}

			renderSensors(thermal, st.ts);
			renderTrendChart();

			// 24h Daily Thermal Summary (v1.4.0)
			var ds = st.daily_stats || {};
			dailyDayPill.textContent = (ds.day ? (ds.day + ' · ') : '') + (ds.samples ? (ds.samples + ' 次采样') : '等待采集');
			if (ds.peak_temp !== null && ds.peak_temp !== undefined) {
				dailyPeakEl.textContent = fmtTemp(ds.peak_temp);
				dailyPeakEl.className = 'zfan-daily-val ' + tempLevelClass(ds.peak_temp, true);
				var pkParts = [];
				if (ds.peak_ts) pkParts.push(fmtClock(ds.peak_ts));
				if (ds.peak_sensor) pkParts.push(ds.peak_sensor);
				dailyPeakSubEl.textContent = pkParts.length ? pkParts.join(' · ') : '今日最高记录';
			} else {
				dailyPeakEl.textContent = '—';
				dailyPeakEl.className = 'zfan-daily-val';
				dailyPeakSubEl.textContent = '等待守护进程写入';
			}
			dailyAvgDutyEl.textContent = (ds.avg_duty_pct !== null && ds.avg_duty_pct !== undefined) ? (ds.avg_duty_pct + '%') : '—';
			var critCnt = Number(ds.crit_events || 0);
			var stallCnt = Number(ds.stall_events || 0);
			dailyCritEl.textContent = critCnt + ' 次';
			dailyCritEl.className = 'zfan-daily-val' + (critCnt > 0 ? ' is-err' : '');
			dailyStallEl.textContent = stallCnt + ' 次';
			dailyStallEl.className = 'zfan-daily-val' + (stallCnt > 0 ? ' is-err' : '');

			// Resolved Webhook channel status pill
			var wr = st.webhook_resolved || {};
			if (wr.ready) {
				whStatusPill.textContent = (wr.source === 'fm350' ? '已复用 FM350 · ' : '独立通道 · ') + (wr.type || 'custom');
				whStatusPill.className = 'zfan-pill ' + (wr.source === 'fm350' ? 'is-ok' : 'is-brand');
			} else {
				whStatusPill.textContent = cfg.webhook_enable ? '未配置目标地址' : '未配置通道';
				whStatusPill.className = 'zfan-pill' + (cfg.webhook_enable ? ' is-warn' : '');
			}
		}

		function refreshNow() {
			if (typeof document !== 'undefined' && document.hidden)
				return Promise.resolve();
			if (pollInFlight)
				return Promise.resolve();
			pollInFlight = true;
			return Promise.all([
				callStatus().catch(function() { return null; }),
				callHistory().catch(function() { return null; })
			]).then(function(res) {
				if (res[1] && Array.isArray(res[1].points))
					historyData = res[1].points;
				if (res[0]) {
					applyStatus(res[0]);
					writeFanCache(res[0], historyData, logLines);
				}
			}).finally(function() {
				pollInFlight = false;
			});
		}

		poll.add(refreshNow, 3);

		renderLogs();
		applyStatus(status);
		if (fromCache)
			refreshNow();

		return E('div', { 'class': 'zfan-page' }, [
			topbar,
			toastBox,
			warningsBox,
			cockpitPane,
			curvePane,
			hardwarePane,
			saveBar
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
