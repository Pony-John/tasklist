/**
 * DOM 小工具：只做「造节点」这一件事，不含任何业务含义。
 * 视图层、弹窗、提示都靠它，替换成别的写法也只影响这一个文件。
 */

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);

  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (key === 'text') {
      node.textContent = String(value);
      continue;
    }
    node.setAttribute(key, value === true ? '' : String(value));
  }

  for (const child of [].concat(children).flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  return node;
}

export function clear(node) {
  // 不用 replaceChildren：Firefox 78 / Chromium 86 之前的浏览器没有它
  while (node.firstChild) node.removeChild(node.firstChild);
}
