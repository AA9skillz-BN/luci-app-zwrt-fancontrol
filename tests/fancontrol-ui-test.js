#!/usr/bin/env node
'use strict';

const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const viewPath = process.argv[2];
if (!viewPath) {
	console.error('Usage: node fancontrol-ui-test.js <path-to-overview.js>');
	process.exit(2);
}

const source = fs.readFileSync(viewPath, 'utf8');

// Static contract checks
assert(!source.includes('window.confirm(') && !/\bconfirm\s*\(/.test(source), 'overview.js must never call window.confirm()');
assert(!source.includes('location.reload'), 'overview.js must never force location.reload()');
assert(!source.includes('backdrop-filter'), 'overview.js must never inject backdrop-filter');
assert(!source.includes('#333') && !source.includes('#e6e6e6'), 'overview.js must not hardcode theme-breaking #333/#e6e6e6');
assert(source.includes("'require ui';"), 'overview.js must require LuCI ui');
assert(source.includes('ui.showModal('), 'overview.js must use ui.showModal for destructive confirmations');
assert(source.includes('luci.zwrt_fancontrol'), 'overview.js must call native luci.zwrt_fancontrol ubus object');
assert(source.includes('?v=1.5.0'), 'overview.js must bump CSS cache-busting query to ?v=1.5.0');
assert(source.includes('document.hidden'), 'overview.js must pause 3s polling when document.hidden');
assert(source.includes('pointercancel'), 'overview.js must clean up curve drag on pointercancel');
assert(source.includes("s.category") && !source.includes("s.group"), 'overview.js must match s.category === modem instead of s.group');
assert(source.includes('pwm_invert'), 'overview.js must expose pwm_invert toggle');
assert(source.includes('min_spin_duty'), 'overview.js must expose min_spin_duty input');
assert(source.includes('clear_webhook_url'), 'overview.js must support clear_webhook_url');
assert(source.includes('clear_webhook_secret'), 'overview.js must support clear_webhook_secret');
assert(source.includes('exportHistoryCsv') || source.includes('text/csv'), 'overview.js must support exporting history CSV');

// Behavioral execution inside a lightweight DOM + LuCI sandbox
const rpcResponses = {
	status: {
		version: '1.0.0',
		daemon_running: true,
		daemon_uptime: 120,
		board: { model: 'AirPi AP3000M', board_name: 'airpi,ap3000m', is_ap3000m_16g: false },
		config: {
			enabled: true, mode: 'auto', manual_duty: 128, curve_mode: 'linear', preset: 'balanced',
			curve_points: [ { t: 35, d: 64 }, { t: 50, d: 128 }, { t: 68, d: 192 }, { t: 85, d: 255 } ],
			driver: 'auto', driver_path: '', fan_gpio: 540, fan_freq: 15000,
			poll_interval: 5, hysteresis: 4, min_hold: 60,
			kickstart_enable: true, kickstart_duty: 200, kickstart_sec: 2,
			temp_crit: 95, crit_guard: true, fail_duty: 255, fail_count: 3, stop_duty: 64,
			modem_enable: true, slow_interval: 30, disabled_sensors: [], log_level: 1,
			webhook_enable: true, webhook_reuse_fm350: true, webhook_type: 'feishu', webhook_url: '', webhook_url_set: true, webhook_url_masked: 'https://open.feishu.cn/open-apis/bot/v2/hook/****', webhook_secret: '', webhook_secret_set: false,
			pwm_invert: false, min_spin_duty: 0
		},
		webhook_resolved: { ready: true, source: 'fm350', type: 'feishu' },
		daily_stats: {
			day: '2026-12-18', samples: 42, peak_temp: 71.2, peak_ts: 1700000120, peak_sensor: 'Wi-Fi 5G',
			avg_duty_pct: 54, crit_events: 0, stall_events: 0
		},
		active_adapter: { id: 'hwmon:hwmon2:pwm1', type: 'hwmon', type_label: 'hwmon 硬件 PWM', name: 'pwmfan (pwm1)', path: '/sys/class/hwmon/hwmon2/pwm1', writable: true, rpm_path: null },
		adapters: [],
		warnings: [],
		fan: { duty: 128, pct: 50, raw: 128, rpm: null, mode_effective: 'auto', reason: '平滑线性温控 · 65.0°C -> 70%', crit_active: false, selftest_remaining: 0 },
		thermal: {
			peak_temp: 65.0, dominant_id: 'hwmon:mt7915_phy1:temp1', dominant_name: 'Wi-Fi 5G',
			valid_count: 3, active_count: 3, total_count: 4,
			sensors: [
				{ id: 'hwmon:mt7915_phy1:temp1', name: 'Wi-Fi 5G', temp_c: 65.0, valid: true, enabled: true, active: true, is_dominant: true, path: '/sys/class/hwmon/hwmon4/temp1_input' },
				{ id: 'hwmon:cpu_thermal:temp1', name: 'CPU / SoC', temp_c: 0.0, valid: false, enabled: true, active: false, is_dominant: false, path: '/sys/class/hwmon/hwmon1/temp1_input', reason: '读数为 0°C（传感器未校准或未接线，已排除仲裁）' }
			]
		}
	},
	history: { points: [ [ 1700000000, 620, 128, null ], [ 1700000010, 650, 160, null ] ] },
	logs: { lines: [ '12-06 23:40:00 [INF] zwrt-fand v1.0.0 启动' ] },
	set_mode: { ok: true, mode: 'manual', manual_duty: 64 },
	set_override: { ok: true, active: true, duty: 255, label: '强冷 15m', duration: 900, remaining_sec: 900 },
	test_webhook: { ok: true, source: 'fm350', type: 'feishu' }
};

const rpcCalls = [];
const modalEvents = [];
const pollCallbacks = [];

function makeNode(tag, attrs, children) {
	const listeners = {};
	const classes = new Set();
	const node = {
		tagName: String(tag || 'div').toUpperCase(),
		attrs: {},
		style: {
			setProperty: function(k, v) { this[k] = v; }
		},
		children: [],
		textContent: '',
		value: '',
		checked: false,
		disabled: false,
		get className() { return Array.from(classes).join(' '); },
		set className(v) {
			classes.clear();
			String(v || '').split(/\s+/).filter(Boolean).forEach(function(c) { classes.add(c); });
		},
		classList: {
			add: function(c) { classes.add(c); },
			remove: function(c) { classes.delete(c); },
			toggle: function(c, force) {
				if (force === undefined) {
					if (classes.has(c)) classes.delete(c); else classes.add(c);
				} else if (force) {
					classes.add(c);
				} else {
					classes.delete(c);
				}
			},
			contains: function(c) { return classes.has(c); }
		},
		set innerHTML(v) { if (v === '') this.children = []; },
		get firstChild() { return this.children[0] || null; },
		setAttribute: function(k, v) { this.attrs[k] = String(v); if (k === 'class') this.className = v; },
		getAttribute: function(k) { return this.attrs[k]; },
		appendChild: function(ch) { if (ch != null) this.children.push(ch); return ch; },
		insertBefore: function(ch, ref) {
			const idx = this.children.indexOf(ref);
			if (idx >= 0) this.children.splice(idx, 0, ch); else this.children.unshift(ch);
			return ch;
		},
		removeChild: function(ch) {
			const idx = this.children.indexOf(ch);
			if (idx >= 0) this.children.splice(idx, 1);
		},
		addEventListener: function(ev, fn) {
			if (!listeners[ev]) listeners[ev] = [];
			listeners[ev].push(fn);
		},
		dispatch: function(ev, arg) {
			(listeners[ev] || []).forEach(function(fn) { fn(arg || { preventDefault: function() {} }); });
		},
		getBoundingClientRect: function() { return { left: 0, top: 0, width: 680, height: 265 }; }
	};
	if (attrs) {
		Object.keys(attrs).forEach(function(k) {
			if (k === 'class') node.className = attrs[k];
			else if (k === 'click' && typeof attrs[k] === 'function') node.addEventListener('click', attrs[k]);
			else if (k === 'value') node.value = String(attrs[k]);
			else if (k === 'disabled' && attrs[k] !== null) node.disabled = true;
			else if (attrs[k] !== null && attrs[k] !== undefined) node.attrs[k] = String(attrs[k]);
		});
	}
	if (typeof children === 'string') {
		node.textContent = children;
	} else if (Array.isArray(children)) {
		children.forEach(function(ch) {
			if (typeof ch === 'string') node.textContent += ch;
			else if (ch != null) node.appendChild(ch);
		});
	}
	return node;
}

function findAll(root, pred, out) {
	out = out || [];
	if (!root || typeof root !== 'object') return out;
	if (pred(root)) out.push(root);
	if (Array.isArray(root.children)) {
		root.children.forEach(function(ch) { findAll(ch, pred, out); });
	}
	return out;
}

const sandbox = {
	console,
	Promise,
	setTimeout,
	clearTimeout,
	Object,
	Array,
	Number,
	String,
	Math,
	Date,
	JSON,
	isNaN,
	parseInt,
	E: makeNode,
	L: { resource: function(p) { return '/luci-static/resources/' + p; } },
	window: {
		addEventListener: function() {},
		removeEventListener: function() {}
	},
	document: {
		hidden: false,
		activeElement: null,
		head: makeNode('head'),
		body: makeNode('body'),
		querySelector: function() { return null; },
		createElement: function(tag) { return makeNode(tag); },
		createElementNS: function(_ns, tag) { return makeNode(tag); },
		createTextNode: function(s) { return { textContent: String(s), children: [] }; }
	},
	view: { extend: function(spec) { return spec; } },
	poll: { add: function(fn) { pollCallbacks.push(fn); } },
	rpc: {
		declare: function(desc) {
			return function() {
				const args = Array.prototype.slice.call(arguments);
				rpcCalls.push({ method: desc.method, args: args });
				return Promise.resolve(rpcResponses[desc.method] || { ok: true });
			};
		}
	},
	ui: {
		showModal: function(title, children) {
			modalEvents.push({ title, children });
		},
		hideModal: function() {}
	}
};

// Strip LuCI 'require ...' pragmas and expose internal helper checks via wrapper
const body = source.replace(/^\s*'require\s+[^']+';\s*$/gm, '');
const wrapped = '(function() {\n' + body + '\n})()';
const viewObj = vm.runInNewContext(wrapped, sandbox, { filename: viewPath });

// Also test buildCurvePathData directly for true stepped stairs vs linear
const helperExport = body.replace(/return\s+view\.extend\([\s\S]*$/, 'return { buildCurvePathData, isRpcOk, dutyToPct };');
const helpers = vm.runInNewContext('(function() {\n' + helperExport + '\n})()', sandbox, { filename: viewPath });

assert.strictEqual(helpers.isRpcOk({ ok: true }), true);
assert.strictEqual(helpers.isRpcOk({ rc: 0 }), false, 'malformed {rc:0} without ok:true must be rejected');
assert.strictEqual(helpers.isRpcOk({ ok: true, error: 'boom' }), false);
assert.strictEqual(helpers.isRpcOk(null), false);

const pts = [ { t: 35, d: 64 }, { t: 50, d: 128 }, { t: 68, d: 192 }, { t: 85, d: 255 } ];
const idX = function(t) { return t; };
const idY = function(d) { return d; };
const stepped = helpers.buildCurvePathData(pts, 'stepped', idX, idY, 20, 105);
// Stepped path must move horizontally to 50 at y=64, then vertically at x=50 to y=128
assert(stepped.line.includes('M 20.0 64.0 L 50.0 64.0 L 50.0 128.0 L 68.0 128.0 L 68.0 192.0 L 85.0 192.0 L 85.0 255.0 L 105.0 255.0'),
	'stepped curve must render true horizontal-then-vertical steps, got: ' + stepped.line);

const linear = helpers.buildCurvePathData(pts, 'linear', idX, idY, 20, 105);
assert(linear.line.includes('M 20.0 64.0 L 35.0 64.0 L 50.0 128.0 L 68.0 192.0 L 85.0 255.0 L 105.0 255.0'),
	'linear curve must render smooth interpolated segments, got: ' + linear.line);

(async function runAsyncChecks() {
	const loaded = await viewObj.load();
	const root = viewObj.render(loaded);
	assert(root.classList.contains('zfan-page'), 'root node must have .zfan-page');
	assert.strictEqual(pollCallbacks.length, 1, 'should register single 3s poll callback');

	// Verify 3 tabs rendered
	const tabs = findAll(root, function(n) { return n.attrs && n.attrs['data-tab']; });
	assert.strictEqual(tabs.length, 3, 'should render exactly 3 workspace tabs');

	// Verify clicking Quiet 25% triggers immediate set_mode RPC without modal interruption
	const quietBtn = findAll(root, function(n) { return n.attrs && n.attrs['data-mode-id'] === 'quiet'; })[0];
	assert(quietBtn, 'quiet quick-mode button must exist');
	const beforeCount = rpcCalls.length;
	quietBtn.dispatch('click');
	await new Promise(function(r) { setTimeout(r, 20); });
	assert.strictEqual(modalEvents.length, 0, 'normal cooling speed change must not interrupt with modal');
	const setCall = rpcCalls.slice(beforeCount).find(function(c) { return c.method === 'set_mode'; });
	assert(setCall && setCall.args[0] === 'manual' && setCall.args[1] === 64, 'quiet button must call set_mode(manual, 64)');

	// Verify clicking 0% stop opens safety confirmation modal before sending RPC
	const stopBtn = findAll(root, function(n) { return n.tagName === 'BUTTON' && n.textContent === '0% 停转'; })[0];
	assert(stopBtn, '0% stop button must exist');
	const callsBeforeStop = rpcCalls.length;
	stopBtn.dispatch('click');
	await new Promise(function(r) { setTimeout(r, 20); });
	assert.strictEqual(modalEvents.length, 1, '0% stop must prompt ui.showModal confirmation');
	assert.strictEqual(rpcCalls.length, callsBeforeStop, '0% stop must not execute before user confirms');

	// Verify clicking temporary Boost 15m button calls set_override(900, 255, '强冷 15m')
	const boostBtn = findAll(root, function(n) { return n.attrs && n.attrs['data-override-id'] === 'boost15'; })[0];
	assert(boostBtn, 'temporary boost 15m button must exist');
	const beforeOv = rpcCalls.length;
	boostBtn.dispatch('click');
	await new Promise(function(r) { setTimeout(r, 20); });
	const ovCall = rpcCalls.slice(beforeOv).find(function(c) { return c.method === 'set_override'; });
	assert(ovCall && ovCall.args[0] === 900 && ovCall.args[1] === 255 && ovCall.args[2] === '强冷 15m',
		'boost15 button must call set_override(900, 255, 强冷 15m)');

	// Verify 24h daily thermal summary strip renders peak & avg duty
	const dailyNode = findAll(root, function(n) { return n.attrs && n.attrs['data-daily-stats'] === '1'; })[0];
	assert(dailyNode, '24h daily thermal stats strip must exist');
	const dailyText = findAll(dailyNode, function() { return true; }).map(function(n) { return n.textContent || ''; }).join(' ');
	assert(dailyText.includes('71.2°C') && dailyText.includes('54%'), 'daily stats strip must render peak temp and avg duty, got: ' + dailyText);

	// Verify clicking test webhook button calls test_webhook RPC
	const whTestBtn = findAll(root, function(n) { return n.attrs && n.attrs['data-wh-test'] === '1'; })[0];
	assert(whTestBtn, 'test webhook button must exist');
	const beforeWh = rpcCalls.length;
	whTestBtn.dispatch('click');
	await new Promise(function(r) { setTimeout(r, 20); });
	const whCall = rpcCalls.slice(beforeWh).find(function(c) { return c.method === 'test_webhook'; });
	assert(whCall, 'clicking test webhook button must invoke test_webhook RPC');

	// Verify no fabricated RPM shown when rpm === null
	const allText = findAll(root, function() { return true; }).map(function(n) { return n.textContent || ''; }).join(' ');
	assert(!allText.includes('dBA') && !allText.includes('CFM'), 'UI must never fabricate acoustic dBA or airflow CFM');
	const rpmPill = findAll(root, function(n) { return n.textContent && n.textContent.includes('RPM') && n.style.display !== 'none'; })
		.filter(function(n) { return !n.textContent.includes('测速针脚'); });
	assert.strictEqual(rpmPill.length, 0, 'RPM pill must stay hidden when board lacks fan*_input tach');

	// Verify RF-4: saving 0 values (night_max_duty=0, stop_duty=0) sends 0, NOT fallback defaults (128/64)
	const stopIn = findAll(root, function(n) { return n.attrs && n.attrs['data-cfg-key'] === 'stop_duty'; })[0];
	const nightMaxIn = findAll(root, function(n) { return n.attrs && n.attrs['data-cfg-key'] === 'night_max_duty'; })[0];
	const saveBtn = findAll(root, function(n) { return n.attrs && n.attrs['data-save-cfg'] === '1'; })[0];
	assert(stopIn && nightMaxIn && saveBtn, 'stop_duty, night_max_duty inputs and page-level save button must exist');
	stopIn.value = '0';
	stopIn.dispatch('change');
	nightMaxIn.value = '0';
	nightMaxIn.dispatch('change');
	const beforeSave = rpcCalls.length;
	saveBtn.dispatch('click');
	await new Promise(function(r) { setTimeout(r, 20); });
	const saveCall = rpcCalls.slice(beforeSave).find(function(c) { return c.method === 'set_config'; });
	assert(saveCall && saveCall.args[0], 'clicking save must invoke set_config');
	assert.strictEqual(saveCall.args[0].stop_duty, 0, 'stop_duty=0 must persist as 0, got: ' + saveCall.args[0].stop_duty);
	assert.strictEqual(saveCall.args[0].night_max_duty, 0, 'night_max_duty=0 must persist as 0, got: ' + saveCall.args[0].night_max_duty);

	// Verify 3s poll skips when document.hidden === true
	const callsBeforeHiddenPoll = rpcCalls.length;
	sandbox.document.hidden = true;
	await pollCallbacks[0]();
	assert.strictEqual(rpcCalls.length, callsBeforeHiddenPoll, 'poll must skip RPCs when document.hidden is true');
	sandbox.document.hidden = false;

	// Verify CSV export button exists
	const csvBtn = findAll(root, function(n) { return n.attrs && n.attrs['data-export-csv'] === '1'; })[0];
	assert(csvBtn, 'export history CSV button must exist');

	console.log('zwrt-fancontrol UI behavioral & contract tests passed');
})().catch(function(err) {
	console.error(err);
	process.exit(1);
});
