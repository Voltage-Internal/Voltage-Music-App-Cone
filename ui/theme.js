'use strict';
// Appearance settings: accent colour, background, cover tint and motion. Loaded in <head> so the
// saved look applies before the first paint. Values override the semantic tokens in tokens.css.

const THEME_KEY = 'vp.appearance';

const ACCENTS = [
  { id: 'voltage', name: 'Voltage', hex: '#ffd400' },
  { id: 'lime', name: 'Lime', hex: '#b6f04a' },
  { id: 'mint', name: 'Mint', hex: '#4fe3b4' },
  { id: 'sky', name: 'Sky', hex: '#5ec8ff' },
  { id: 'lilac', name: 'Lilac', hex: '#b9a6ff' },
  { id: 'pink', name: 'Pink', hex: '#ff76b4' },
  { id: 'coral', name: 'Coral', hex: '#ff8266' },
];

// frame, panel, raised, the rgb that tints fills and borders, then text, muted and faint text.
const BACKGROUNDS = [
  { id: 'indigo', name: 'Indigo night', c: ['#08081a', '#12122b', '#1d1d38', '180, 190, 255', '#f5f6fb', '#a9afcf', '#8189ad'] },
  { id: 'graphite', name: 'Graphite', c: ['#050506', '#17171b', '#212126', '255, 255, 255', '#f4f4f1', '#a9a9a6', '#8c8c86'] },
  { id: 'forest', name: 'Forest', c: ['#060c09', '#101a15', '#1a2620', '170, 235, 200', '#f2f7f4', '#a3b8ad', '#7d9488'] },
  { id: 'wine', name: 'Wine', c: ['#10070b', '#1d1016', '#2a1820', '255, 185, 210', '#f8f2f4', '#c0a7b1', '#977f89'] },
];

const THEME_DEFAULTS = { accent: '#ffd400', background: 'indigo', coverTint: true, motion: true };

function loadAppearance() {
  try { return { ...THEME_DEFAULTS, ...JSON.parse(localStorage.getItem(THEME_KEY) || '{}') }; } catch { return { ...THEME_DEFAULTS }; }
}

function saveAppearance(a) {
  try { localStorage.setItem(THEME_KEY, JSON.stringify(a)); } catch {}
  applyAppearance(a);
}

function hexRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

const mixWhite = ([r, g, b], t) => `rgb(${[r, g, b].map((v) => Math.round(v + (255 - v) * t)).join(', ')})`;

function luminance([r, g, b]) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function applyAppearance(a = loadAppearance()) {
  const root = document.documentElement;
  const rgb = hexRgb(a.accent) || hexRgb(THEME_DEFAULTS.accent);
  const set = (k, v) => root.style.setProperty(k, v);
  set('--color-primary', `rgb(${rgb.join(', ')})`);
  set('--color-primary-hover', mixWhite(rgb, 0.2));
  set('--color-primary-pale', mixWhite(rgb, 0.45));
  set('--color-primary-soft', `rgba(${rgb.join(', ')}, 0.14)`);
  // Dark text on light accents, white on dark ones, whichever reads better.
  set('--color-on-primary', luminance(rgb) > 0.18 ? '#121212' : '#ffffff');

  const bg = (BACKGROUNDS.find((b) => b.id === a.background) || BACKGROUNDS[0]).c;
  set('--color-frame', bg[0]);
  set('--color-panel', bg[1]);
  set('--color-raised', bg[2]);
  [['1', 0.04], ['2', 0.07], ['3', 0.10], ['4', 0.14]].forEach(([n, o]) => set(`--color-fill-${n}`, `rgba(${bg[3]}, ${o})`));
  set('--color-border', `rgba(${bg[3]}, 0.10)`);
  set('--color-border-strong', `rgba(${bg[3]}, 0.20)`);
  set('--color-text', bg[4]);
  set('--color-text-muted', bg[5]);
  set('--color-text-faint', bg[6]);
  set('--color-overlay', `color-mix(in srgb, ${bg[2]} 85%, transparent)`);

  root.classList.toggle('no-cover-tint', !a.coverTint);
  root.classList.toggle('reduce-motion', !a.motion);
}

/** True when the user or the system asked for less motion. */
const motionReduced = () => !loadAppearance().motion || matchMedia('(prefers-reduced-motion: reduce)').matches;

applyAppearance();

/** The Appearance card on the settings page. */
function appearanceCard() {
  const a = loadAppearance();
  const update = (patch) => { Object.assign(a, patch); saveAppearance(a); render(); };
  const swatch = (hex, name, on) => h('button', {
    class: `swatch${on ? ' on' : ''}`, style: `--swatch:${hex}`, title: name, 'aria-label': name, 'aria-pressed': String(on),
    onclick: () => update({ accent: hex }),
  });
  const presetOn = ACCENTS.some((c) => c.hex === a.accent);
  const custom = h('input', { type: 'color', value: a.accent, 'aria-label': 'Custom accent colour' });
  custom.addEventListener('change', () => update({ accent: custom.value }));
  const toggle = (label, hint, key) => h('label', { class: 'switch-row' },
    h('span', null, h('b', { text: label }), h('span', { class: 'muted', text: hint })),
    h('input', { type: 'checkbox', class: 'switch', checked: a[key], onchange: (e) => update({ [key]: e.target.checked }) }));

  return h('div', { class: 'settings-card' },
    h('h3', { text: 'Appearance' }),
    h('div', { class: 'field-label', text: 'Accent colour' }),
    h('div', { class: 'swatches' },
      ACCENTS.map((c) => swatch(c.hex, c.name, c.hex === a.accent)),
      h('label', { class: `swatch custom${presetOn ? '' : ' on'}`, title: 'Custom colour', style: `--swatch:${a.accent}` }, custom)),
    h('div', { class: 'field-label', text: 'Background' }),
    h('div', { class: 'bg-options' }, BACKGROUNDS.map((b) => h('button', {
      class: 'bg-option', 'aria-pressed': String(b.id === a.background), onclick: () => update({ background: b.id }),
      style: `--bg-frame:${b.c[0]};--bg-panel:${b.c[1]}`,
    }, h('span', { class: 'bg-chip' }), b.name))),
    toggle('Cover colours', 'Tint the page with the playing song\'s cover', 'coverTint'),
    toggle('Animations', 'Moving Surge dots and page transitions', 'motion'),
    h('div', { class: 'form-row', style: 'justify-content:flex-start' },
      h('button', { class: 'btn small', text: 'Reset to default', onclick: () => update({ ...THEME_DEFAULTS }) })));
}
