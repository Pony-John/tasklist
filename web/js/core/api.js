/**
 * 通信层：整个前端唯一知道「HTTP」的地方。
 *
 * 后端约定：任何请求都返回 { ok: true, data } 或 { ok: false, error: { code, message } }。
 * 这里把后者的形状翻译成异常，让上层用 try/catch 处理，不用层层判断 response.ok。
 *
 * 换后端、加鉴权、换协议（比如 WebSocket）都只改这个文件。
 */

const BASE = '/api';

export class ApiError extends Error {
  constructor(code, message, status) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

async function request(method, path, body) {
  let response;

  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('NETWORK', '连不上后端：确认 node server/index.mjs 还在运行', 0);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError('BAD_RESPONSE', '后端返回的不是 JSON', response.status);
  }

  if (!payload || payload.ok !== true) {
    throw new ApiError(
      payload?.error?.code ?? 'UNKNOWN',
      payload?.error?.message ?? '未知错误',
      response.status,
    );
  }

  return payload.data;
}

export const api = {
  // 读
  getState: () => request('GET', '/state'),
  getValidate: () => request('GET', '/validate'),

  // 分组
  createGroup: (body) => request('POST', '/groups', body),
  updateGroup: (id, patch) => request('PATCH', `/groups/${encodeURIComponent(id)}`, patch),
  deleteGroup: (id) => request('DELETE', `/groups/${encodeURIComponent(id)}`),
  reorderGroups: (ids) => request('PUT', '/groups/order', { ids }),

  // 任务
  createTask: (body) => request('POST', '/tasks', body),
  updateTask: (id, patch) => request('PATCH', `/tasks/${encodeURIComponent(id)}`, patch),
  deleteTask: (id) => request('DELETE', `/tasks/${encodeURIComponent(id)}`),
  restoreTask: (id) => request('POST', `/tasks/${encodeURIComponent(id)}/restore`),
  setStatus: (id, status, suspendReason) => request('PUT', `/tasks/${encodeURIComponent(id)}/status`, {
    status,
    ...(suspendReason === undefined ? {} : { suspend_reason: suspendReason }),
  }),
  moveTask: (id, groupId, index) => request('POST', `/tasks/${encodeURIComponent(id)}/move`, {
    group_id: groupId,
    ...(index === undefined ? {} : { index }),
  }),
  reorderTasks: (groupId, ids) => request('PUT', '/tasks/order', { group_id: groupId, ids }),
};
