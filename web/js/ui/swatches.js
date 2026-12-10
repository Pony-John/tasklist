/**
 * 色卡选择控件（弹窗里的一种字段类型）
 *
 * 形态：上面一排"色组"胶囊 → 下面一屏该组的色块网格。
 * 颜色本身只用色块表达，文字只出现在两处：色组名、色块悬停时的提示。
 *
 * 值统一放在一个隐藏 input 里（name 由字段给出），
 * 这样弹窗的 FormData 收集逻辑一行都不用改。取值只有三种：
 *   auto        自动（按分组固定一个预设色）
 *   tone:N      预设色号 1..8
 *   #RRGGBB     自定义色（存到 group.style.accent）
 */

import { el, clear } from './dom.js';
import { PALETTES, findPaletteOf } from './palettes.js';

const AUTO = 'auto';

/**
 * @param {{name:string, label:string, value?:string}} field
 * @returns {{node: HTMLElement, input: HTMLInputElement}}
 */
export function buildSwatchField(field) {
  let current = field.value || AUTO;
  let openPalette = findPaletteOf(current)?.id ?? 'mist';

  const input = el('input', { type: 'hidden', name: field.name, value: current });
  const tabs = el('div', { class: 'swatches__tabs', role: 'tablist' });
  const grid = el('div', { class: 'swatches__grid' });

  const autoButton = el('button', {
    type: 'button',
    class: 'swatches__auto',
    title: '不指定颜色，按分组固定一个预设色',
  }, [
    el('span', { class: 'swatches__auto-dot', 'aria-hidden': 'true' }),
    el('span', { text: '自动' }),
  ]);

  function pick(value) {
    current = value;
    input.value = value;
    paint();
  }

  function paint() {
    autoButton.dataset.selected = current === AUTO ? '1' : null;
    // 当前值在哪个组里就打开哪一组；用户手动切过的组在没换值时保持不动
    openPalette = findPaletteOf(current)?.id ?? openPalette;
    paintTabs();
    paintGrid();
  }

  function paintTabs() {
    clear(tabs);
    for (const palette of PALETTES) {
      const tab = el(
        'button',
        {
          type: 'button',
          class: 'swatches__tab',
          role: 'tab',
          title: palette.hint,
          'aria-selected': String(palette.id === openPalette),
          'data-active': palette.id === openPalette ? '1' : null,
          text: palette.name,
        },
      );
      tab.addEventListener('click', () => {
        openPalette = palette.id;
        paintTabs();
        paintGrid();
      });
      tabs.append(tab);
    }
  }

  function paintGrid() {
    clear(grid);
    const palette = PALETTES.find((item) => item.id === openPalette) ?? PALETTES[0];
    for (const color of palette.colors) {
      const selected = color.value === current;
      const button = el(
        'button',
        {
          type: 'button',
          class: 'swatch',
          title: color.label, // 颜色名只在悬停时出现
          'aria-label': color.label,
          'aria-pressed': String(selected),
          'data-value': color.value,
          'data-selected': selected ? '1' : null,
          style: `--swatch: ${color.swatch ?? color.value}`,
        },
        [el('span', { class: 'swatch__dot', 'aria-hidden': 'true' })],
      );
      button.addEventListener('click', () => pick(color.value));
      grid.append(button);
    }
  }

  autoButton.addEventListener('click', () => pick(AUTO));
  paint();

  const node = el('div', { class: 'field field--swatches swatches' }, [
    el('span', { class: 'field__label', text: field.label }),
    input,
    autoButton,
    tabs,
    grid,
  ]);

  return { node, input };
}

/** 值 → 要写进 group.style 的补丁（accent 与 tone 互斥，避免两套颜色打架） */
export function colorPatch(value) {
  if (!value || value === AUTO) return { accent: null, tone: null };
  if (value.startsWith('tone:')) {
    const tone = Number(value.slice(5));
    return Number.isInteger(tone) && tone >= 1 && tone <= 8
      ? { accent: null, tone }
      : { accent: null, tone: null };
  }
  return /^#[0-9a-fA-F]{6}$/.test(value)
    ? { accent: value.toLowerCase(), tone: null }
    : { accent: null, tone: null };
}

/** 当前 group.style → 控件值（打开弹窗时用来定位"现在选的是哪一个"） */
export function colorValueOf(style) {
  const accent = style?.accent;
  if (typeof accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(accent)) return accent.toLowerCase();
  const tone = style?.tone;
  return Number.isInteger(tone) && tone >= 1 && tone <= 8 ? `tone:${tone}` : AUTO;
}
