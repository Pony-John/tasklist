/**
 * 分组色卡（本地资源，不联网、不引外部图片）
 *
 * 为什么按"色组"组织而不是给一长串颜色：
 *   一个人挑颜色时其实先挑"气质"（柔、灰、艳、旧），再挑具体一格。
 *   所以这里把颜色按调性分组，每组内部是同一套明度/饱和度区间，随便抽两三个搭在一起也不打架。
 *
 * 两种值：
 *   `tone:1..8`  → 原来的手调三色（底色/字色/描边都是人配好的），见 tokens.css 的 --hat-N-*
 *   `#RRGGBB`    → 存进 group.style.accent，帽子三色由 CSS 用 color-mix 现场兑出来
 */

/** 八个预设色号（和 v0.6 的手调色板完全一致，老数据就是这些值） */
export const PRESET_PALETTE = {
  id: 'preset',
  name: '预设',
  hint: '原来那套手调色，底/字/边都是配好的',
  colors: [
    { label: '蓝', value: 'tone:1', swatch: '#1d3a72' },
    { label: '琥珀', value: 'tone:2', swatch: '#6f4508' },
    { label: '青绿', value: 'tone:3', swatch: '#14564a' },
    { label: '玫瑰', value: 'tone:4', swatch: '#81283f' },
    { label: '紫', value: 'tone:5', swatch: '#463286' },
    { label: '橄榄', value: 'tone:6', swatch: '#524a17' },
    { label: '天青', value: 'tone:7', swatch: '#14485c' },
    { label: '灰', value: 'tone:8', swatch: '#38414f' },
  ],
};

/**
 * 各色组。前四组偏"能天天看"，后三组偏"想强调一点"。
 * 色值取自常见设计系统的中间明度（Tailwind / Material / Radix 一档），
 * 中国传统色那组取自「中国传统色彩」公开色表（胭脂 #9d2933、石青 #1685a9 等）。
 */
export const PALETTES = [
  PRESET_PALETTE,
  {
    id: 'mist',
    name: '柔雾',
    hint: '低饱和，安静但分得清',
    colors: [
      { label: '雾蓝', value: '#6f8fb3' },
      { label: '灰青', value: '#7ba3a4' },
      { label: '藕荷', value: '#a58aa8' },
      { label: '灰玫', value: '#b4797f' },
      { label: '苔绿', value: '#8a9a6b' },
      { label: '沙金', value: '#b39461' },
      { label: '黛紫', value: '#8286b0' },
      { label: '陶土', value: '#b07f6c' },
    ],
  },
  {
    id: 'morandi',
    name: '莫兰迪',
    hint: '掺灰，一组放一起最稳',
    colors: [
      { label: '灰绿', value: '#8fa383' },
      { label: '灰蓝', value: '#8b9bab' },
      { label: '灰粉', value: '#c2a3a0' },
      { label: '灰紫', value: '#9c92a8' },
      { label: '灰杏', value: '#c6ad8f' },
      { label: '灰青', value: '#93a8a4' },
      { label: '灰褐', value: '#a3907f' },
      { label: '灰橄榄', value: '#9a9a7b' },
    ],
  },
  {
    id: 'china',
    name: '中国传统',
    hint: '胭脂、石青、缃色、黛蓝……',
    colors: [
      { label: '胭脂', value: '#9d2933' },
      { label: '朱砂', value: '#ff461f' },
      { label: '藤黄', value: '#ffb61e' },
      { label: '缃色', value: '#f0c239' },
      { label: '石青', value: '#1685a9' },
      { label: '花青', value: '#003472' },
      { label: '黛蓝', value: '#425066' },
      { label: '竹青', value: '#789262' },
    ],
  },
  {
    id: 'vivid',
    name: '高饱和',
    hint: '想一眼看见就用这组',
    colors: [
      { label: '玫红', value: '#e11d48' },
      { label: '橙', value: '#f97316' },
      { label: '明黄', value: '#eab308' },
      { label: '翠绿', value: '#22c55e' },
      { label: '青', value: '#06b6d4' },
      { label: '蓝', value: '#3b82f6' },
      { label: '紫', value: '#8b5cf6' },
      { label: '品红', value: '#ec4899' },
    ],
  },
  {
    id: 'earth',
    name: '大地',
    hint: '旧纸、木头、秋天的颜色',
    colors: [
      { label: '赭石', value: '#9c5333' },
      { label: '驼', value: '#a88462' },
      { label: '橄榄', value: '#6b7f4e' },
      { label: '松绿', value: '#4f6d5a' },
      { label: '栗', value: '#60281e' },
      { label: '谷黄', value: '#ca9a4b' },
      { label: '灰褐', value: '#7a6a58' },
      { label: '砖', value: '#b25d25' },
    ],
  },
  {
    id: 'neutral',
    name: '中性',
    hint: '不抢眼，适合"归档型"分组',
    colors: [
      { label: '石墨', value: '#334155' },
      { label: '炭', value: '#475569' },
      { label: '蓝灰', value: '#64748b' },
      { label: '暖灰', value: '#78716c' },
      { label: '石灰', value: '#57534e' },
      { label: '烟', value: '#6b7280' },
    ],
  },
];

/** 值 → 色组（用来把弹窗打开时就选中"当前颜色在哪一组"） */
export function findPaletteOf(value) {
  if (!value || value === 'auto') return null;
  return PALETTES.find((palette) => palette.colors.some((color) => color.value === value)) ?? null;
}
