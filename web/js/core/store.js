/**
 * 状态层：内存里那一份「后端数据的镜像」。只存、只通知，不做业务判断。
 *
 * 设计上有意只放"事实"：groups / tasks / schema_version。
 * 选中哪个分组、主题、是否展开回收站，都属于界面状态，不进这里（见 main.js 的 ui）。
 */

const listeners = new Set();

let state = { schema_version: 1, groups: [], tasks: [] };

export function getState() {
  return state;
}

export function setState(next) {
  state = next;
  for (const listener of listeners) {
    try { listener(state); } catch { /* 单个订阅者出错不影响其他订阅者 */ }
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
