/**
 * 显示格式化：把数据字段翻译成人话。
 * 只做字符串，不碰 DOM——以后换语言、换日期写法只改这里。
 */

/** due_at：null → 空；"2026-12-07" → "12月7日"；"2026-12-07T18:00" → "12月7日 18:00" */
export function formatDue(dueAt) {
  if (!dueAt) return '';
  const [datePart, timePart] = dueAt.split('T');
  const [, month, day] = datePart.split('-').map(Number);
  const base = `${month}月${day}日`;
  return timePart ? `${base} ${timePart}` : base;
}

export function formatCount(n, unit = '项') {
  return `${n} ${unit}`;
}
