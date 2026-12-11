/**
 * 自定义帽子色（group.style.accent）→ 三个可用的派生色（底/字/线）。
 *
 * 为什么在 JS 里算，而不是只靠 CSS 的 color-mix：
 *   麒麟 V10 自带浏览器可能是 Firefox 78 ESR 或较旧的 Chromium，
 *   color-mix() 在它们上面还不存在（Chrome 111 / Firefox 113 才有）。
 *   这里按 CSS 的同一套规则先算成 #RRGGBB，写进卡片的行内变量；
 *   CSS 里的 color-mix 只是"新浏览器上的等价实现"，两边结果一样。
 *
 * 依赖：tokens.css 的 --bg / --fg / --line / --accent-tint-*。
 * 换主题（light/dark/contrast）时这几个值会变，所以缓存按主题名失效。
 */

let cache = { theme: null, base: null };

function readVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function parseColor(value, fallback) {
  if (!value) return fallback;
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const body = hex[1].length === 3
      ? hex[1].split('').map((c) => c + c).join('')
      : hex[1];
    return [
      parseInt(body.slice(0, 2), 16),
      parseInt(body.slice(2, 4), 16),
      parseInt(body.slice(4, 6), 16),
    ];
  }
  const rgb = value.match(/^rgba?\(([^)]+)\)$/i);
  if (rgb) {
    const parts = rgb[1].split(/[,/\s]+/).filter(Boolean).slice(0, 3).map(Number);
    if (parts.length === 3 && parts.every((n) => n >= 0 && n <= 255)) return parts;
  }
  return fallback;
}

function parsePercent(value, fallback) {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n / 100 : fallback;
}

function mix(first, second, ratio) {
  const r = first[0] * ratio + second[0] * (1 - ratio);
  const g = first[1] * ratio + second[1] * (1 - ratio);
  const b = first[2] * ratio + second[2] * (1 - ratio);
  return '#' + [r, g, b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('');
}

function baseColors() {
  const theme = document.documentElement.dataset.theme || 'light';
  if (cache.theme === theme && cache.base) return cache.base;

  cache = {
    theme,
    base: {
      bg: parseColor(readVar('--bg'), [255, 255, 255]),
      fg: parseColor(readVar('--fg'), [27, 31, 38]),
      line: parseColor(readVar('--line'), [226, 231, 238]),
      tintBg: parsePercent(readVar('--accent-tint-bg'), 0.16),
      tintInk: parsePercent(readVar('--accent-tint-ink'), 0.56),
      tintLine: parsePercent(readVar('--accent-tint-line'), 0.30),
    },
  };
  return cache.base;
}

const BUBBLE_BG = 0.24;    // 与 components.css 的 --task-bubble 一致
const BUBBLE_HOVER = 0.40;
const BUBBLE_LINE = 0.45;

/**
 * @param {string} accent #RRGGBB
 * @returns {string} 可直接塞进 style 的变量串
 */
export function accentVars(accent) {
  const base = baseColors();
  const tint = parseColor(accent, base.fg);
  const toneBg = mix(tint, base.bg, base.tintBg);
  const toneInk = mix(tint, base.fg, base.tintInk);
  const toneLine = mix(tint, base.line, base.tintLine);

  return [
    `--tone-accent: ${accent}`,
    `--tone-bg: ${toneBg}`,
    `--tone-ink: ${toneInk}`,
    `--tone-line: ${toneLine}`,
    // 任务气泡：在"帽子底色"上再兑一次卡片底色，和 CSS 的写法同源
    `--task-bubble: ${mix(parseColor(toneBg, base.bg), base.bg, BUBBLE_BG)}`,
    `--task-bubble-hover: ${mix(parseColor(toneBg, base.bg), base.bg, BUBBLE_HOVER)}`,
    `--task-bubble-line: ${mix(parseColor(toneLine, base.line), base.bg, BUBBLE_LINE)}`,
  ].join('; ');
}
