// ==UserScript==
// @name         Responsive Layout Grid Overlay
// @namespace    http://tampermonkey.net/
// @version      0.3.0
// @description  Overlays a configurable column grid (columns, gutters, margins, max width, baseline) on any page, with per-breakpoint settings, to check that content lines up. Never changes the page layout.
// @author       Rob Wood
// @license      MIT
// @icon         https://www.google.com/s2/favicons?sz=64&domain=robertwood.me
// @homepage     https://github.com/cubik73/Tampermonkey-Scripts/
// @supportURL   https://github.com/cubik73/Tampermonkey-Scripts/issues
// @updateURL    https://raw.githubusercontent.com/cubik73/Tampermonkey-Scripts/main/layout-grid.user.js
// @downloadURL  https://raw.githubusercontent.com/cubik73/Tampermonkey-Scripts/main/layout-grid.user.js
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @noframes
// ==/UserScript==

(function () {
    'use strict';

    // Kept in sync with the @version header above.
    const SCRIPT_VERSION = '0.3.0';

    // Lengths are CSS strings (px, rem, vw, %, clamp(), calc()…); a bare
    // number means px. maxWidth and baseline use '' for "none"/"off".
    const DEFAULTS = {
        enabled: false,
        collapsed: false,
        color: '#ff3366',
        opacity: 0.15,
        baseline: '',      // row height for horizontal baseline lines
        showNumbers: true,
        breakpoints: [
            { min: 0,    columns: 4,  gutter: '16px', margin: '16px', maxWidth: '' },
            { min: 768,  columns: 8,  gutter: '24px', margin: '32px', maxWidth: '' },
            { min: 1280, columns: 12, gutter: '24px', margin: '40px', maxWidth: '1440px' },
        ],
    };

    // Per site, since every site has its own grid.
    const STORAGE_KEY = `lg-settings:${location.host}`;

    // Normalises stored values: v0.2 saved px numbers, v0.1 saved strings.
    const toLen = (v) => (v == null ? '' : typeof v === 'number' ? `${v}px` : String(v).trim());
    // What actually goes into CSS: a bare number gets px.
    const cssLen = (v) => {
        const t = String(v).trim();
        return /^-?(\d+\.?\d*|\.\d+)$/.test(t) ? `${t}px` : t;
    };
    const validLen = (prop, v) => v.trim() === '' || CSS.supports(prop, cssLen(v));

    function loadSettings() {
        const saved = GM_getValue(STORAGE_KEY, null);
        const s = structuredClone(DEFAULTS);
        if (saved && typeof saved === 'object') Object.assign(s, saved);
        if (!Array.isArray(s.breakpoints) || !s.breakpoints.length) s.breakpoints = structuredClone(DEFAULTS.breakpoints);
        s.baseline = toLen(s.baseline);
        for (const bp of s.breakpoints) {
            bp.gutter = toLen(bp.gutter);
            bp.margin = toLen(bp.margin);
            bp.maxWidth = toLen(bp.maxWidth);
        }
        return s;
    }
    let S = loadSettings();
    const save = () => GM_setValue(STORAGE_KEY, S);

    // Same rule as min-width media queries: the largest min that fits wins.
    function activeBreakpoint(bps, width) {
        let best = null;
        for (const bp of bps) {
            if (width >= bp.min && (!best || bp.min >= best.min)) best = bp;
        }
        return best || bps.reduce((a, b) => (b.min < a.min ? b : a));
    }

    // DevTools-style stepping inside a CSS value: changes the number the
    // caret is in (or the nearest one before it), keeping its unit, so
    // `clamp(1rem, 4vw, 3rem)` can be nudged one part at a time.
    function stepLength(value, caret, delta) {
        if (value.trim() === '') { value = '0px'; caret = 0; }
        const nums = [...value.matchAll(/-?(?:\d+\.?\d*|\.\d+)/g)];
        if (!nums.length) return null;
        const m = nums.find((x) => caret >= x.index && caret <= x.index + x[0].length)
            || nums.filter((x) => x.index < caret).pop()
            || nums[0];
        let n = Math.round((parseFloat(m[0]) + delta) * 1000) / 1000;
        // A lone length can't go negative; inside calc()/clamp() it may.
        if (nums.length === 1) n = Math.max(0, n);
        const s = String(n);
        return {
            value: value.slice(0, m.index) + s + value.slice(m.index + m[0].length),
            start: m.index,
            end: m.index + s.length,
        };
    }

    // ---------------------------------------------------------------------
    // Shadow DOM host: overlay + panel, isolated from page CSS both ways.
    // ---------------------------------------------------------------------
    const host = document.createElement('div');
    host.id = 'lg-host';
    host.style.cssText = 'position:fixed; top:0; left:0; width:0; height:0; z-index:2147483646; pointer-events:none;';
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });

    root.innerHTML = `
        <style>
            :host { all: initial; }
            .grid, .baseline {
                position: fixed; top: 0; bottom: 0; left: 0; right: 0;
                pointer-events: none;
            }
            .grid {
                display: grid;
                margin-inline: auto;
                box-sizing: border-box;
            }
            .col {
                background: var(--lg-color);
                opacity: var(--lg-opacity);
                font: 10px/1 -apple-system, "Segoe UI", Arial, sans-serif;
                color: #000;
                text-align: center;
                padding-top: 4px;
            }
            .baseline {
                background-image: repeating-linear-gradient(to bottom,
                    var(--lg-color) 0 1px, transparent 1px var(--lg-baseline));
                opacity: calc(var(--lg-opacity) * 2);
            }
            .hidden { display: none !important; }

            #panel {
                position: fixed; bottom: 10px; left: 10px;
                pointer-events: auto;
                background: #1e1e1e; color: #eee;
                font: 12px/1.4 -apple-system, "Segoe UI", Arial, sans-serif;
                padding: 8px 10px; border-radius: 6px;
                box-shadow: 0 2px 10px rgba(0,0,0,.5);
                max-width: calc(100vw - 20px);
                box-sizing: border-box;
            }
            #panel b { color: #fff; }
            .head { display: flex; gap: 8px; align-items: center; }
            .head .spacer { flex: 1; }
            button {
                font: inherit; color: #eee; background: #333;
                border: 1px solid #555; border-radius: 3px;
                padding: 1px 6px; cursor: pointer;
            }
            button:hover { background: #444; }
            label { display: inline-flex; gap: 4px; align-items: center; }
            table { border-collapse: collapse; margin: 6px 0; }
            th { font-weight: normal; opacity: .7; text-align: left; padding: 0 3px; }
            td { padding: 1px 3px; }
            tr.active td { background: #2a4a6a; }
            input[type=number], input[type=text] {
                font: inherit; color: #eee; background: #111;
                border: 1px solid #555; border-radius: 3px;
                padding: 1px 4px; width: 64px; box-sizing: border-box;
            }
            /* Lengths grow to fit long values like clamp() where supported. */
            input[type=text] { field-sizing: content; width: auto; min-width: 64px; max-width: 220px; }
            input[aria-invalid=true] { border-color: #d9363e; }
            .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 4px; }
            .hint { margin-top: 4px; opacity: .6; }
        </style>
        <div class="baseline hidden"></div>
        <div class="grid hidden"></div>
        <div id="panel">
            <div class="head">
                <b>Layout Grid</b><span style="opacity:.6">v${SCRIPT_VERSION}</span>
                <label><input type="checkbox" id="enabled"> show</label>
                <span class="spacer"></span>
                <span id="status" style="opacity:.7"></span>
                <button id="collapse" aria-label="Collapse panel"></button>
            </div>
            <div id="body">
                <table>
                    <thead><tr>
                        <th>min-width px</th><th>columns</th><th>gutter</th><th>margin</th><th>max width</th><th></th>
                    </tr></thead>
                    <tbody id="bps"></tbody>
                </table>
                <button id="add">+ breakpoint</button>
                <div class="row">
                    <label>colour <input type="color" id="color"></label>
                    <label>opacity <input type="range" id="opacity" min="0.05" max="0.6" step="0.05"></label>
                    <label>baseline <input type="text" id="baseline" placeholder="off" spellcheck="false"></label>
                    <label><input type="checkbox" id="numbers"> numbers</label>
                    <button id="reset">reset</button>
                </div>
                <div class="hint">
                    Sizes take any CSS length (rem, vw, %, clamp()…); a plain number is px.<br>
                    ↑/↓ steps the number at the cursor: ±1 · Shift ±10 · Ctrl/Cmd ±100 · Alt ±0.1.<br>
                    Saved per site. Alt+Shift+G toggles the grid.
                </div>
            </div>
        </div>
    `;

    const $ = (id) => root.getElementById(id);
    const gridEl = root.querySelector('.grid');
    const baselineEl = root.querySelector('.baseline');

    // ---------------------------------------------------------------------
    // Overlay rendering
    // ---------------------------------------------------------------------
    function render() {
        const width = window.innerWidth;
        const bp = activeBreakpoint(S.breakpoints, width);

        host.style.setProperty('--lg-color', S.color);
        host.style.setProperty('--lg-opacity', S.opacity);

        gridEl.classList.toggle('hidden', !S.enabled);
        const cols = Math.max(1, Math.min(48, parseInt(bp.columns, 10) || 1));
        gridEl.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
        gridEl.style.columnGap = cssLen(bp.gutter) || '0';
        gridEl.style.paddingInline = cssLen(bp.margin) || '0';
        gridEl.style.maxWidth = cssLen(bp.maxWidth) || 'none';
        if (gridEl.children.length !== cols || gridEl.dataset.numbers !== String(S.showNumbers)) {
            gridEl.replaceChildren(...Array.from({ length: cols }, (_, i) => {
                const c = document.createElement('div');
                c.className = 'col';
                if (S.showNumbers) c.textContent = i + 1;
                return c;
            }));
            gridEl.dataset.numbers = String(S.showNumbers);
        }

        const baseline = cssLen(S.baseline);
        const hasBaseline = baseline !== '' && parseFloat(baseline) !== 0;
        baselineEl.classList.toggle('hidden', !S.enabled || !hasBaseline);
        if (hasBaseline) host.style.setProperty('--lg-baseline', baseline);
        syncBaselineScroll();

        $('status').textContent = `${width}px · ≥${bp.min} · ${cols} col`;
        root.querySelectorAll('#bps tr').forEach((tr, i) => tr.classList.toggle('active', S.breakpoints[i] === bp));
    }

    // Baseline lines track the document, not the viewport, so they stay
    // on the text as the page scrolls.
    function syncBaselineScroll() {
        baselineEl.style.backgroundPositionY = `${-window.scrollY}px`;
    }

    // ---------------------------------------------------------------------
    // Panel
    // ---------------------------------------------------------------------

    // Arrow-key stepping for every field in the panel. Fires 'input' so
    // each field's own handler validates, saves and re-renders.
    root.addEventListener('keydown', (e) => {
        const el = e.target;
        if (!(el instanceof HTMLInputElement)) return;
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        if (el.type !== 'number' && !('length' in el.dataset)) return;
        e.preventDefault();
        const step = (e.ctrlKey || e.metaKey) ? 100 : e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
        const delta = e.key === 'ArrowUp' ? step : -step;

        if (el.type === 'number') {
            // Whole numbers only (px breakpoints, column count).
            let v = (Number(el.value) || 0) + Math.sign(delta) * Math.max(1, Math.abs(delta));
            if (el.min !== '') v = Math.max(Number(el.min), v);
            if (el.max !== '') v = Math.min(Number(el.max), v);
            el.value = v;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return;
        }

        const r = stepLength(el.value, el.selectionStart ?? el.value.length, delta);
        if (!r) return;
        el.value = r.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.setSelectionRange(r.start, r.end);
    });

    function numberInput(value, label, onChange, { min = 0, max } = {}) {
        const el = document.createElement('input');
        el.type = 'number';
        el.min = String(min);
        if (max != null) el.max = String(max);
        el.value = value;
        el.setAttribute('aria-label', label);
        el.addEventListener('input', () => {
            const ok = el.validity.valid;
            el.setAttribute('aria-invalid', String(!ok));
            if (ok) { onChange(el.value); save(); render(); }
        });
        return el;
    }

    // `prop` is the CSS property the value is checked against.
    function wireLength(el, value, prop, onChange) {
        el.type = 'text';
        el.dataset.length = '';
        el.spellcheck = false;
        el.value = value;
        const check = () => {
            const ok = validLen(prop, el.value);
            el.setAttribute('aria-invalid', String(!ok));
            return ok;
        };
        check();
        el.addEventListener('input', () => { if (check()) { onChange(el.value.trim()); save(); render(); } });
        return el;
    }

    function lengthInput(value, label, prop, onChange, placeholder) {
        const el = document.createElement('input');
        el.setAttribute('aria-label', label);
        if (placeholder) el.placeholder = placeholder;
        return wireLength(el, value, prop, onChange);
    }

    function buildBreakpointRows() {
        // Keep the table in ascending order so it reads like a stylesheet.
        S.breakpoints.sort((a, b) => a.min - b.min);
        const rows = S.breakpoints.map((bp) => {
            const tr = document.createElement('tr');
            const minEl = numberInput(bp.min, 'Breakpoint min-width in px', (v) => { bp.min = Math.max(0, parseInt(v, 10) || 0); });
            // Re-sort only when the user leaves the field, so the row doesn't jump while typing.
            minEl.addEventListener('change', () => { buildBreakpointRows(); render(); });
            const cells = [
                minEl,
                numberInput(bp.columns, 'Columns', (v) => { bp.columns = Math.max(1, Math.min(48, parseInt(v, 10) || 1)); }, { min: 1, max: 48 }),
                lengthInput(bp.gutter, 'Gutter', 'column-gap', (v) => { bp.gutter = v; }, '0'),
                lengthInput(bp.margin, 'Outer margin', 'padding-left', (v) => { bp.margin = v; }, '0'),
                lengthInput(bp.maxWidth, 'Max width', 'max-width', (v) => { bp.maxWidth = v; }, 'none'),
            ];

            const del = document.createElement('button');
            del.textContent = '×';
            del.setAttribute('aria-label', 'Remove breakpoint');
            del.disabled = S.breakpoints.length === 1;
            del.addEventListener('click', () => {
                S.breakpoints.splice(S.breakpoints.indexOf(bp), 1);
                save(); buildBreakpointRows(); render();
            });

            for (const el of [...cells, del]) {
                const td = document.createElement('td');
                td.appendChild(el);
                tr.appendChild(td);
            }
            return tr;
        });
        $('bps').replaceChildren(...rows);
    }

    function syncControls() {
        $('enabled').checked = S.enabled;
        $('color').value = S.color;
        $('opacity').value = S.opacity;
        $('baseline').value = S.baseline;
        $('numbers').checked = S.showNumbers;
        $('body').classList.toggle('hidden', S.collapsed);
        $('collapse').textContent = S.collapsed ? '+' : '–';
        $('collapse').setAttribute('aria-label', S.collapsed ? 'Expand panel' : 'Collapse panel');
        buildBreakpointRows();
    }

    function setEnabled(on) {
        S.enabled = on;
        $('enabled').checked = on;
        save(); render();
    }

    wireLength($('baseline'), S.baseline, 'height', (v) => { S.baseline = v; });
    $('enabled').addEventListener('change', (e) => setEnabled(e.target.checked));
    $('collapse').addEventListener('click', () => { S.collapsed = !S.collapsed; save(); syncControls(); });
    $('color').addEventListener('input', (e) => { S.color = e.target.value; save(); render(); });
    $('opacity').addEventListener('input', (e) => { S.opacity = Number(e.target.value); save(); render(); });
    $('numbers').addEventListener('change', (e) => { S.showNumbers = e.target.checked; save(); render(); });
    $('add').addEventListener('click', () => {
        const last = S.breakpoints[S.breakpoints.length - 1];
        S.breakpoints.push({ ...last, min: Math.max(window.innerWidth, last.min + 1) });
        save(); buildBreakpointRows(); render();
    });
    $('reset').addEventListener('click', () => {
        S = { ...structuredClone(DEFAULTS), enabled: S.enabled, collapsed: S.collapsed };
        save(); syncControls(); render();
    });

    // ---------------------------------------------------------------------
    // Wiring
    // ---------------------------------------------------------------------
    window.addEventListener('resize', render);
    window.addEventListener('scroll', syncBaselineScroll, { passive: true });

    document.addEventListener('keydown', (e) => {
        // e.code, not e.key: on macOS Alt changes the produced character.
        if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyG') {
            e.preventDefault();
            setEnabled(!S.enabled);
        }
    });

    syncControls();
    render();
})();
