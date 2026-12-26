import { notifyProposalTaskCountsChanged } from '../utils/proposalTaskCounts';
import { notifyChargingStationTaskCountsChanged } from '../utils/chargingStationTaskCounts';
import { notifyLeadTaskCountsChanged } from '../utils/leadTaskCounts';
import { assertSessionToken, sessionFetch as fetch, sessionMode } from '../features/identity/sessions/sessionRequest';

export const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api';

const runProposalTaskMutation = async (request) => {
  const response = await request();
  if (response?.success === true) notifyProposalTaskCountsChanged();
  return response;
};

const runChargingStationTaskMutation = async (request) => {
  const response = await request();
  if (response?.success === true) notifyChargingStationTaskCountsChanged();
  return response;
};

const runLeadTaskMutation = async (request) => {
  const response = await request();
  if (response?.success === true) notifyLeadTaskCountsChanged();
  return response;
};

const fileStamp = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

const parseDispositionFilename = (disposition) => {
  if (!disposition) return null;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8 && utf8[1]) {
    try { return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, '')); } catch { /* silent */ }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain && plain[1] ? plain[1].trim() : null;
};

const triggerDownload = (href, filename) => {
  const a = document.createElement('a');
  a.href = href;
  a.download = filename || '';
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { try { a.remove(); } catch { /* silent */ } }, 5000);
};

const saveDownloadResponse = async (response, fallbackName) => {
  const filename = parseDispositionFilename(response.headers.get('content-disposition')) || fallbackName;
  const objectUrl = URL.createObjectURL(await response.blob());
  triggerDownload(objectUrl, filename);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  return filename;
};

const parseJsonSafe = async (response) => {
  const text = await response.text();
  if (!text) throw new Error(`Server không trả dữ liệu (HTTP ${response.status}). Có thể request bị ngắt do xử lý quá lâu — hãy chia file nhỏ hơn, tắt check trùng/geocode rồi thử lại.`);
  try { return JSON.parse(text); } catch {
    if (response.status === 404) {
      throw new Error('Không tìm thấy API (404). Backend có thể chưa được cập nhật hoặc chưa khởi động lại.');
    }
    if (response.status >= 500) throw new Error(`Server lỗi (HTTP ${response.status}). Có thể import quá lâu trên VPS chậm — hãy chia file <200 dòng, tắt check trùng/geocode rồi thử lại.`);
    throw new Error(`Phản hồi không hợp lệ (HTTP ${response.status})`);
  }
};

const importErrorMessage = (err) => {
  const msg = String((err && err.message) || '');
  if (/Failed to fetch|NetworkError|load failed/i.test(msg)) {
    return 'Mất kết nối tới server khi import (VPS xử lý quá lâu hoặc mạng chập chờn). Hãy chia file <200 dòng, tắt check trùng/geocode rồi thử lại.';
  }
  if (/aborted|abort/i.test(msg)) return 'Import bị hủy do quá thời gian. Hãy chia file nhỏ hơn rồi thử lại.';
  return msg || 'Lỗi kết nối server';
};

const fetchWithImportTimeout = (url, options = {}, timeoutMs = 10 * 60 * 1000) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
};

let authExpiredNotified = false;

export const resetAuthExpiredFlag = () => { authExpiredNotified = false; };

export const trustedBrowserService = {
  list: (token, userId) => api.getWithAuth(`/auth/trusted-browsers${userId ? `?user_id=${encodeURIComponent(userId)}` : ''}`, token),
  revoke: (token, id, version) => api.postWithAuth(`/auth/trusted-browsers/${encodeURIComponent(id)}/revoke`, { expected_version: version }, token),
};

const handleUnauthorized = (response) => {
  if (sessionMode) return;
  if (response.status === 401) {
    let hadToken = false;
    try {
      hadToken = !!localStorage.getItem('token');
      localStorage.removeItem('token');
    } catch { /* silent */ }
    if (typeof window !== 'undefined' && hadToken && !authExpiredNotified) {
      authExpiredNotified = true;
      window.dispatchEvent(new Event('auth:expired'));
      setTimeout(() => { authExpiredNotified = false; }, 5000);
    }
  }
};

export const api = {
  async get(endpoint) {
    const response = await fetch(`${API_URL}${endpoint}`);
    const data = await response.json();
    return data;
  },

  async post(endpoint, body) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    try {
      return await response.json();
    } catch {
      throw new Error(`Không nhận được phản hồi hợp lệ từ server (HTTP ${response.status}). Vui lòng thử lại sau.`);
    }
  },

  async put(endpoint, body) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await response.json();
    return data;
  },

  async delete(endpoint) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      method: 'DELETE'
    });
    const data = await response.json();
    return data;
  },

  async getWithAuth(endpoint, token) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    handleUnauthorized(response);
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('json')) {
      if (response.status === 404) {
        throw new Error(`Không tìm thấy API ${endpoint} (404). Backend có thể chưa được cập nhật hoặc chưa khởi động lại.`);
      }
      throw new Error(`API ${endpoint} trả về nội dung không phải JSON (HTTP ${response.status}).`);
    }
    try {
      return await response.json();
    } catch (error) {
      if (error?.code === 'SESSION_CHANGED') throw error;
      throw new Error(`API ${endpoint} trả về JSON không hợp lệ (HTTP ${response.status}).`);
    }
  },

  async postWithAuth(endpoint, body, token) {
    let response;
    try {
      response = await fetchWithImportTimeout(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(body)
      });
    } catch (err) {
      throw new Error(importErrorMessage(err));
    }
    handleUnauthorized(response);
    if (response.status === 413) throw new Error('Dữ liệu import quá lớn (HTTP 413). Hãy chia file <200 dòng rồi import từng phần.');
    if (response.status === 429) throw new Error('Thao tác quá nhanh (HTTP 429). Hãy chờ 1 phút rồi thử lại.');
    if (response.status === 504) throw new Error('Server xử lý quá lâu (HTTP 504). Hãy chia file <200 dòng, tắt check trùng/geocode rồi thử lại.');
    const data = await parseJsonSafe(response);
    return data;
  },

  async putWithAuth(endpoint, body, token) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
    handleUnauthorized(response);
    const data = await response.json();
    return data;
  },

  async deleteWithAuth(endpoint, token) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    handleUnauthorized(response);
    const data = await response.json();
    return data;
  },

  async patchWithAuth(endpoint, body, token) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
    handleUnauthorized(response);
    const data = await response.json();
    return data;
  },

  async downloadWithAuth(endpoint, token) {
    const response = await fetch(`${API_URL}${endpoint}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    handleUnauthorized(response);
    if (!response.ok) {
      let message = `Tải file thất bại (HTTP ${response.status})`;
      try {
        const err = await response.json();
        if (err && err.message) message = err.message;
      } catch { /* silent */ }
      throw new Error(message);
    }
    return response;
  },

  async uploadWithAuth(endpoint, formData, token) {
    let response;
    try {
      response = await fetchWithImportTimeout(`${API_URL}${endpoint}`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` },
        body: formData
      });
    } catch (err) {
      throw new Error(importErrorMessage(err));
    }
    handleUnauthorized(response);
    if (response.status === 413) throw new Error('File quá lớn (HTTP 413). Hãy chia file <200 dòng hoặc nén <8MB rồi thử lại.');
    if (response.status === 429) throw new Error('Thao tác quá nhanh (HTTP 429). Hãy chờ 1 phút rồi thử lại.');
    if (response.status === 504) throw new Error('Server xử lý quá lâu (HTTP 504). Hãy chia file <200 dòng, tắt check trùng rồi thử lại.');
    const data = await parseJsonSafe(response);
    return data;
  }
};

export const downloadAuthenticatedFile = async (endpoint, token, filename, contentTypes) => {
  const response = await api.downloadWithAuth(endpoint, token);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (!contentTypes.some(type => contentType.includes(type))) {
    throw new Error(`Máy chủ trả về định dạng file không hợp lệ (${contentType || 'không rõ định dạng'}).`);
  }
  return saveDownloadResponse(response, filename);
};

export const cmsReportService = {
  getStatus: token => api.getWithAuth('/admin/cms-reports/status', token),
  run: (from, to, token, { rawOnly = false } = {}) =>
    api.postWithAuth('/admin/cms-reports/run', { from, to, ...(rawOnly && { rawOnly }) }, token)
};

export const cmsVehicleService = {
  run: (from, to, token, { all = false } = {}) =>
    api.postWithAuth('/admin/cms-reports/vehicles/run', { from, to, all }, token)
};
export const cmsCustomerService = {
  run: token => api.postWithAuth('/admin/cms-reports/customers/run', {}, token)
};
export const cmsStationService = {
  run: token => api.postWithAuth('/admin/cms-reports/stations/run', {}, token)
};
export const cmsAreaService = {
  run: token => api.postWithAuth('/admin/cms-reports/areas/run', {}, token)
};

const _pendingGets = new Map();
const _pendingAuthGets = new Map();
function dedupGet(endpoint) {
  if (_pendingGets.has(endpoint)) return _pendingGets.get(endpoint);
  const p = api.get(endpoint).finally(() => _pendingGets.delete(endpoint));
  _pendingGets.set(endpoint, p);
  return p;
}
function dedupGetWithAuth(endpoint, token) {
  assertSessionToken(token);
  let requests = _pendingAuthGets.get(token);
  if (!requests) {
    requests = new Map();
    _pendingAuthGets.set(token, requests);
  }
  if (requests.has(endpoint)) return requests.get(endpoint);
  const p = api.getWithAuth(endpoint, token).finally(() => {
    requests.delete(endpoint);
    if (!requests.size) _pendingAuthGets.delete(token);
  });
  requests.set(endpoint, p);
  return p;
}

export const stationService = {
  getAll(token) {
    return token ? api.getWithAuth('/stations', token) : api.get('/stations');
  },
  getAllWithParams(queryString) {
    return api.get(`/stations?${queryString}`);
  },
  getById(id) {
    return api.get(`/stations/${id}`);
  },
  create(station, token) {
    return api.postWithAuth('/stations', station, token);
  },
  update(id, station, token) {
    return api.putWithAuth(`/stations/${id}`, station, token);
  },
  delete(id, token) {
    return api.deleteWithAuth(`/stations/${id}`, token);
  },
  activity(id, token) {
    return api.getWithAuth(`/stations/${id}/activity`, token);
  },
  sourceProposal(id, token) {
    return api.getWithAuth(`/stations/${id}/proposal`, token);
  }
};

export const leadService = {
  getAllWithParams(queryString, token) {
    return api.getWithAuth(`/admin/leads?${queryString}`, token);
  },
  getById(id, token) {
    return api.getWithAuth(`/admin/leads/${id}`, token);
  },
  create(data, token) {
    return runLeadTaskMutation(() => api.postWithAuth('/admin/leads', data, token));
  },
  update(id, data, token) {
    return runLeadTaskMutation(() => api.putWithAuth(`/admin/leads/${id}`, data, token));
  },
  delete(id, token) {
    return runLeadTaskMutation(() => api.deleteWithAuth(`/admin/leads/${id}`, token));
  },
  restore(id, token) {
    return runLeadTaskMutation(() => api.postWithAuth(`/admin/leads/${id}/restore`, {}, token));
  },
  bulkDelete(ids, token) {
    return runLeadTaskMutation(() => api.postWithAuth('/admin/leads/bulk-delete', { ids }, token));
  },
  assign(id, assigneeUserId, token, reason) {
    return runLeadTaskMutation(() => api.postWithAuth(`/admin/leads/${id}/assign`, { assignee_user_id: assigneeUserId, reason }, token));
  },
  bulkAssign(ids, assigneeUserId, token, reason) {
    return runLeadTaskMutation(() => api.postWithAuth('/admin/leads/bulk-assign', { ids, assignee_user_id: assigneeUserId, reason }, token));
  },
  getGdkvOptions(token) {
    return api.getWithAuth('/admin/leads/assignee-options', token);
  },
  getTaskCounts(token) {
    return api.getWithAuth('/admin/leads/task-counts', token);
  },
  getSalesOptions(token) {
    return api.getWithAuth('/admin/users/options/all?pool=sales', token);
  },
  assignments(id, token) {
    return api.getWithAuth(`/admin/leads/${id}/assignments`, token);
  },
  journey(id, token) {
    return api.getWithAuth(`/admin/leads/${id}/journey`, token);
  },
  createProposal(id, data, token, idempotencyKey) {
    const body = idempotencyKey ? { ...data, idempotency_key: idempotencyKey } : data;
    return api.postWithAuth(`/admin/leads/${id}/create-proposal`, body, token);
  },
  saveAndCreateProposal(id, data, token, idempotencyKey) {
    return runLeadTaskMutation(async () => {
      const response = await fetch(`${API_URL}/admin/leads/${id}/save-and-create-proposal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({ ...data, idempotency_key: idempotencyKey })
      });
      handleUnauthorized(response);
      const result = await parseJsonSafe(response);
      return { ...result, httpStatus: response.status };
    });
  }
};

export const proposalService = {
  getAll(token) {
    return token ? api.getWithAuth('/proposals', token) : api.get('/proposals');
  },
  getById(id) {
    return api.get(`/proposals/${id}`);
  },
  create(proposal, token, formId, skipNearby) {
    const params = [];
    if (formId) params.push(`formId=${formId}`);
    if (skipNearby) params.push('skipNearby=1');
    const q = params.length ? `?${params.join('&')}` : '';
    return api.postWithAuth(`/proposals${q}`, proposal, token);
  },
  checkNearby(data, token) {
    return api.postWithAuth('/proposals/check-nearby', data, token);
  },
  createGuest(data) {
    return api.post('/proposals/guest', data);
  },
  checkNearbyPublic(data) {
    return api.post('/proposals/check-nearby-public', data);
  },
  trackByCode(code) {
    return api.get(`/proposals/track/${encodeURIComponent(code)}`);
  }
};

export const evReportService = {
  getNearbyStations(latitude, longitude) {
    return api.post('/ev-reports/nearby-stations', { latitude, longitude });
  },
  getAll(token) {
    return token ? api.getWithAuth('/ev-reports', token) : api.get('/ev-reports');
  },
  getById(id, token) {
    return token ? api.getWithAuth(`/ev-reports/${id}`, token) : api.get(`/ev-reports/${id}`);
  },
  createGuest(data) {
    return api.post('/ev-reports/guest', data);
  },
  checkNearbyPublic(data) {
    return api.post('/ev-reports/check-nearby-public', data);
  },
  adminList(params, token) {
    const qs = params ? `?${new URLSearchParams(params).toString()}` : '';
    return api.getWithAuth(`/ev-reports/admin/list${qs}`, token);
  },
  async adminExport(token) {
    const response = await api.downloadWithAuth('/ev-reports/admin/export', token);
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('spreadsheetml')) {
      throw new Error('Máy chủ trả về nội dung không phải file Excel');
    }
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const name = parseDispositionFilename(response.headers.get('content-disposition')) || `${fileStamp()}_nhu_cau_sac_xe.xlsx`;
    triggerDownload(objectUrl, name);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  },
  adminGetById(id, token) {
    return api.getWithAuth(`/ev-reports/admin/${id}`, token);
  },
  adminUpdate(id, data, token) {
    return api.putWithAuth(`/ev-reports/admin/${id}`, data, token);
  },
  adminDelete(id, token) {
    return api.deleteWithAuth(`/ev-reports/admin/${id}`, token);
  },
  adminCreateProposal(id, token) {
    return api.postWithAuth(`/ev-reports/admin/${id}/create-proposal`, {}, token);
  },
  adminSheetStatus(token) {
    return api.getWithAuth('/ev-reports/admin/google-sheet/status', token);
  },
  adminSheetSync(token) {
    return api.postWithAuth('/ev-reports/admin/google-sheet/sync', {}, token);
  },
  getById(id, token) {
    return api.getWithAuth(`/ev-reports/admin/${id}`, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/ev-reports/admin/${id}`, data, token);
  },
  delete(id, token) {
    return api.deleteWithAuth(`/ev-reports/admin/${id}`, token);
  }
};

export const adminProposalService = {
  getAll(status, token) {
    const query = status ? `?status=${status}` : '';
    return api.getWithAuth(`/admin/proposals${query}`, token);
  },
  getAllWithParams(queryString, token) {
    return api.getWithAuth(`/admin/proposals?${queryString}`, token);
  },
  getById(id, token) {
    return api.getWithAuth(`/admin/proposals/${id}`, token);
  },
  getDetailEdit(id, token) {
    return dedupGetWithAuth(`/admin/proposals/${encodeURIComponent(id)}/detail-edit`, token);
  },
  updateDetailEdit(id, data, token) {
    return runProposalTaskMutation(() => api.patchWithAuth(`/admin/proposals/${encodeURIComponent(id)}/detail-edit`, data, token));
  },
  getChargingStation(id, token) {
    return api.getWithAuth(`/admin/proposals/${id}/charging-station`, token);
  },
  updateStatus(id, status, token, reason, force) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposals/${id}/status`, { status, reason, force: force === true }, token));
  },
  pauseProposal(id, reason, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposals/${id}/pause`, { reason }, token));
  },
  resumeProposal(id, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposals/${id}/resume`, {}, token));
  },
  convertToStation(id, data, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposals/${id}/convert-to-station`, data || {}, token));
  },
  update(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposals/${id}`, data, token));
  },
  delete(id, token) {
    return runProposalTaskMutation(() => api.deleteWithAuth(`/admin/proposals/${id}`, token));
  },
  duplicates(minM, maxM, token) {
    return api.getWithAuth(`/admin/proposals/duplicates?min_m=${minM}&max_m=${maxM}`, token);
  },
  pushCheck(id, token) {
    return api.getWithAuth(`/admin/proposals/${id}/push-check`, token);
  },
  getCompleteness(id, token) {
    return api.getWithAuth(`/admin/proposals/${id}/completeness`, token);
  },
  confirmInfo(id, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposals/${id}/confirm-info`, {}, token));
  },
  reopenInfo(id, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposals/${id}/reopen-info`, {}, token));
  },
  extendDeadline(id, data, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposals/${id}/extend-deadline`, data || {}, token));
  },
  extendInfo(id, token) {
    return api.getWithAuth(`/admin/proposals/${id}/extend-info`, token);
  },
  confirmInfoBatch(token, limit) {
    return runProposalTaskMutation(() => api.postWithAuth('/admin/proposals/confirm-info-batch', { limit: limit || 500 }, token));
  }
};

export const proposalSheetSyncService = {
  getStatus(token) {
    return api.getWithAuth('/admin/proposal-sheet-sync/status', token);
  },
  syncDaily(token) {
    return api.postWithAuth('/admin/proposal-sheet-sync/daily', {}, token);
  }
};

export const leadSheetSyncService = {
  getStatus: (token) => api.getWithAuth('/admin/leads/sheet-sync/status', token),
  start: (token) => api.postWithAuth('/admin/leads/sheet-sync', {}, token)
};

export const onStationSheetSyncService = {
  getStatus(token) {
    return api.getWithAuth('/admin/on-station-sheet-sync/status', token);
  },
  syncDaily(token) {
    return api.postWithAuth('/admin/on-station-sheet-sync/daily', {}, token);
  },
  cancelQueued(token) {
    return api.postWithAuth('/admin/on-station-sheet-sync/cancel', {}, token);
  },
  resolveWarning(id, token) {
    return api.postWithAuth(`/admin/on-station-sheet-sync/warnings/${id}/resolve`, {}, token);
  }
};

export const crmFullSyncService = {
  start(token) {
    return api.postWithAuth('/admin/crm/full-sync', {}, token);
  },
  getStatus(token) {
    return api.getWithAuth('/admin/crm/full-sync/status', token);
  },
  getRuns(token, limit = 10) {
    return api.getWithAuth(`/admin/crm/full-sync/runs?limit=${limit}`, token);
  },
  resume(id, token) {
    return api.postWithAuth(`/admin/crm/full-sync/${id}/resume`, {}, token);
  },
  cancel(id, token) {
    return api.postWithAuth(`/admin/crm/full-sync/${id}/cancel`, {}, token);
  }
};

export const proposalRequestService = {
  getAll(params, token) {
    const qs = params ? `?${params}` : '';
    return api.getWithAuth(`/admin/proposal-requests${qs}`, token);
  },
  getTypes(token) {
    return api.getWithAuth('/admin/proposal-requests/types', token);
  },
  getFilterOptions(token) {
    return api.getWithAuth('/admin/proposal-requests/filter-options', token);
  },
  getUpdateContext(id, token) {
    return api.getWithAuth(`/admin/proposal-requests/${id}/update-context`, token);
  },
  updateProposal(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-requests/${id}/proposal`, data || {}, token));
  },
  complete(id, data, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-requests/${id}/complete`, data || {}, token));
  }
};

export const proposalGradingService = {
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/proposal-grading${qs}`, token);
  },
  getDetail(id, token) {
    return api.getWithAuth(`/admin/proposal-grading/${id}`, token);
  },
  getFilterOptions(token) {
    return api.getWithAuth('/admin/proposal-grading/filter-options', token);
  },
  saveDisplayConfig(data, token) {
    return api.putWithAuth('/admin/proposal-grading/display-config', data || {}, token);
  },
  requestSupplement(id, data, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-grading/${id}/request-supplement`, data || {}, token));
  },
  update(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-grading/${id}`, data, token));
  }
};

export const proposalLayoutService = {
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/proposal-layouts${qs}`, token);
  },
  exportExcel(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return downloadAuthenticatedFile(
      `/admin/proposal-layouts/export${qs}`,
      token,
      'danh-gia-layout.xlsx',
      ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
    );
  },
  getFilterOptions(token) {
    return api.getWithAuth('/admin/proposal-layouts/filter-options', token);
  },
  getDetail(id, token) {
    return api.getWithAuth(`/admin/proposal-layouts/${id}`, token);
  },
  updateLayout(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-layouts/${id}`, data || {}, token));
  },
  requestSupplement(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-layouts/${id}/request-supplement`, data || {}, token));
  },
  cancel(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-layouts/${id}/cancel`, data || {}, token));
  }
};

export const proposalReportService = {
  getDocuments(id, token, owner = false) {
    return api.getWithAuth(owner ? `/my-proposals/${id}/report/documents` : `/admin/proposal-reports/${id}/documents`, token);
  },
  prepareDocuments(id, files, token, owner = false) {
    return api.postWithAuth(owner ? `/my-proposals/${id}/report/documents/prepare` : `/admin/proposal-reports/${id}/documents/prepare`, { files: files.map((file) => ({ id: file.id })) }, token);
  },
  convertDocument(id, documentId, token, owner = false) {
    return api.postWithAuth(owner ? `/my-proposals/${id}/report/documents/${documentId}/convert` : `/admin/proposal-reports/${id}/documents/${documentId}/convert`, {}, token);
  },
  addDocuments(id, files, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-reports/${id}/documents`, { files: files.map((file) => ({ id: file.id })) }, token));
  },
  replaceDocument(id, documentId, file, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-reports/${id}/documents/${documentId}/replace`, { files: [{ id: file.id }] }, token));
  },
  deleteDocument(id, documentId, token) {
    return runProposalTaskMutation(() => api.deleteWithAuth(`/admin/proposal-reports/${id}/documents/${documentId}`, token));
  },
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/proposal-reports${qs}`, token);
  },
  getFilterOptions(token) {
    return api.getWithAuth('/admin/proposal-reports/filter-options', token);
  },
  getDetail(id, token) {
    return api.getWithAuth(`/admin/proposal-reports/${id}`, token);
  },
  upload(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-reports/${id}`, data || {}, token));
  },
  generate(id, blob, proof, token, signaturePositions, confirmModelChange = false, initialSignaturePositions) {
    return runProposalTaskMutation(async () => {
      const body = new FormData();
      body.append('file', blob, 'BCDX.pdf');
      body.append('proof', proof);
      if (signaturePositions) body.append('signature_positions', JSON.stringify(signaturePositions));
      if (initialSignaturePositions) body.append('initial_signature_positions', JSON.stringify(initialSignaturePositions));
      if (confirmModelChange) body.append('confirm_model_change', 'true');
      const response = await fetch(`${API_URL}/admin/proposal-reports/${id}/generate`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body
      });
      handleUnauthorized(response);
      const result = await parseJsonSafe(response);
      if (!response.ok || result.success === false) {
        throw new Error(result.message || `Không gửi được BCĐX (HTTP ${response.status})`);
      }
      return result;
    });
  },
  generatePair(id, entries, confirmRetained, token) {
    return runProposalTaskMutation(async () => {
      const body = new FormData();
      const metadata = entries.map(({ model, blob, proof, signers, initialSigners, retainedDocumentId }) => {
        if (blob) body.append(`file_${model}`, blob, `BCDX_${model}.pdf`);
        return retainedDocumentId
          ? { model, retained_document_id: retainedDocumentId }
          : {
              model,
              proof,
              signature_positions: signers,
              initial_signature_positions: initialSigners
            };
      });
      body.append('documents', JSON.stringify({ entries: metadata, confirm_retained: confirmRetained }));
      const response = await fetch(`${API_URL}/admin/proposal-reports/${id}/generate-pair`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` }, body
      });
      handleUnauthorized(response);
      const result = await parseJsonSafe(response);
      if (!response.ok || result.success === false) {
        throw new Error(result.message || `Không gửi được bộ BCĐX (HTTP ${response.status})`);
      }
      return result;
    });
  },
  getGenerationOptions(id, token) {
    return api.getWithAuth(`/admin/proposal-reports/${id}/generation-options`, token);
  },
  saveGenerationDraft(id, data, token) {
    return api.putWithAuth(`/admin/proposal-reports/${id}/generation-draft`, data, token);
  },
  async previewGeneration(id, data, token) {
    const response = await fetch(`${API_URL}/admin/proposal-reports/${id}/generation-preview?format=json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(data)
    });
    handleUnauthorized(response);
    if (!response.ok) {
      const body = await parseJsonSafe(response);
      throw new Error(body.message || 'Không tạo được bản xem thử');
    }
    const result = await parseJsonSafe(response);
    if (!result.success || !result.data?.pdf) throw new Error(result.message || 'Không nhận được bản xem thử PDF');
    const bytes = Uint8Array.from(atob(result.data.pdf), (char) => char.charCodeAt(0));
    return {
      blob: new Blob([bytes], { type: 'application/pdf' }),
      docxBlob: result.data.docx ? new Blob([
        Uint8Array.from(atob(result.data.docx), (char) => char.charCodeAt(0))
      ], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }) : null,
      warnings: result.data.warnings || [], blocking: result.data.blocking || [], proof: result.data.proof,
      signatureAnchors: result.data.signature_anchors
    };
  },
  requestRevision(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-reports/${id}/request-revision`, data || {}, token));
  }
};

export const proposalApprovalService = {
  getFilterOptions(token) {
    return api.getWithAuth('/admin/proposal-approvals/filter-options', token);
  },
  withdrawSignature(id, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-approvals/${id}/signature-config/withdraw`, {}, token));
  },
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/proposal-approvals${qs}`, token);
  },
  getProposal(id, token) {
    return api.getWithAuth(`/admin/proposal-approvals/${id}`, token);
  },
  requestUpdate(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-approvals/${id}/request-update`, data || {}, token));
  },
  tgdReject(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-approvals/${id}/tgd-reject`, data || {}, token));
  },
  getSignatureConfig(id, token) {
    return api.getWithAuth(`/admin/proposal-approvals/${id}/signature-config`, token);
  },
  updateInitialSignatureLayout(id, data, token) {
    return api.putWithAuth(`/admin/proposal-approvals/${id}/initial-signature-layout`, data || {}, token);
  },
  getSignerCandidates(id, token) {
    return api.getWithAuth(`/admin/proposal-approvals/${id}/signer-candidates`, token);
  },
  getSignatureAnchors(id, token, documentId) {
    const query = documentId ? `?document_id=${encodeURIComponent(documentId)}` : '';
    return api.getWithAuth(`/admin/proposal-approvals/${id}/signature-anchors${query}`, token);
  },
  configureSignature(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-approvals/${id}/signature-config`, data || {}, token));
  }
};

export const supplierService = {
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/suppliers${qs}`, token);
  },
  getDetail(id, token) {
    return api.getWithAuth(`/admin/suppliers/${id}`, token);
  },
  create(data, token) {
    return api.postWithAuth('/admin/suppliers', data || {}, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/admin/suppliers/${id}`, data || {}, token);
  },
  getPoles(id, token) {
    return api.getWithAuth(`/admin/suppliers/${id}/poles`, token);
  },
  assignPole(id, data, token) {
    return api.postWithAuth(`/admin/suppliers/${id}/assign-pole`, data || {}, token);
  },
  syncPoleSuppliers(poleId, suppliers, token) {
    return api.postWithAuth('/admin/suppliers/sync-pole', { pole_id: poleId, suppliers: suppliers || [] }, token);
  }
};

export const warehouseService = {
  listPoles(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/warehouse/poles${qs}`, token);
  },
  createPole(data, token) {
    return api.postWithAuth('/admin/warehouse/poles', data || {}, token);
  },
  updatePole(id, data, token) {
    return api.putWithAuth(`/admin/warehouse/poles/${id}`, data || {}, token);
  },
  deletePole(id, token) {
    return api.deleteWithAuth(`/admin/warehouse/poles/${id}`, token);
  },
  listImports(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/warehouse/imports${qs}`, token);
  },
  getImport(id, token) {
    return api.getWithAuth(`/admin/warehouse/imports/${id}`, token);
  },
  createImport(data, token) {
    return api.postWithAuth('/admin/warehouse/imports', data || {}, token);
  },
  listExports(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/warehouse/exports${qs}`, token);
  },
  getExport(id, token) {
    return api.getWithAuth(`/admin/warehouse/exports/${id}`, token);
  },
  createExport(data, token) {
    return api.postWithAuth('/admin/warehouse/exports', data || {}, token);
  },
  getStock(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/warehouse/stock${qs}`, token);
  },
  async adjustStock(supplierId, poleId, data, token) {
    const response = await api.patchWithAuth(`/admin/warehouse/stock/${supplierId}/${poleId}`, data, token);
    if (!response?.success) {
      throw Object.assign(new Error(response?.message || 'Cập nhật tồn kho thất bại'), { code: response?.code });
    }
    return response;
  },
  exportExcel(resource, token, queryString = '') {
    return excelService.downloadBlob(`/admin/warehouse/export/${resource}${queryString ? `?${queryString}` : ''}`, token, `warehouse_${resource}.xlsx`);
  }
};

export const chargingFinanceService = {
  getStations(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/charging-finance/stations${qs}`, token);
  },
  getInvoices(stationId, queryString, token) {
    const params = new URLSearchParams(queryString || '');
    params.set('charging_station_id', String(stationId));
    return api.getWithAuth(`/admin/charging-finance/invoices?${params.toString()}`, token);
  },
  createInvoice(stationId, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-finance/stations/${stationId}/invoices`, data || {}, token));
  },
  updatePaymentStatus(stationId, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-finance/stations/${stationId}/payment-status`, data || {}, token));
  }
};

export const shippingCarrierService = {
  list(token, options = false) {
    return api.getWithAuth(`/admin/shipping-carriers${options ? '?options=1' : ''}`, token);
  },
  save(id, data, token) {
    return id ? api.putWithAuth(`/admin/shipping-carriers/${id}`, data, token) : api.postWithAuth('/admin/shipping-carriers', data, token);
  },
  remove(id, token) {
    return api.deleteWithAuth(`/admin/shipping-carriers/${id}`, token);
  },
  updateStatus(id, active, token) {
    return api.patchWithAuth(`/admin/shipping-carriers/${id}/status`, { active }, token);
  }
};

export const chargingStationService = {
  async exportExcel({ stage, tab, search, filters = '' }, token) {
    const params = new URLSearchParams({ stage, tab, search });
    new URLSearchParams(filters).forEach((value, key) => params.append(key, value));
    const response = await api.downloadWithAuth(`/admin/charging-stations/export?${params}`, token);
    if (!response.headers.get('content-type')?.includes('spreadsheetml')) {
      throw new Error('Máy chủ trả về nội dung không phải file Excel');
    }
    const objectUrl = URL.createObjectURL(await response.blob());
    const name = parseDispositionFilename(response.headers.get('content-disposition')) || `on-tram_${stage}_${tab}.xlsx`;
    triggerDownload(objectUrl, name);
    setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
  },
  getFilterOptions(token) {
    return api.getWithAuth('/admin/charging-stations/filter-options', token);
  },
  getActivity(id, step, page, token) {
    return api.getWithAuth(`/admin/charging-stations/${id}/activity?${new URLSearchParams({ step, page, limit: 20 })}`, token);
  },
  updateAcceptance(id, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/acceptance`, data, token));
  },
  updateShipmentStatus(id, exportId, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/shipments/${exportId}/status`, data, token));
  },
  updateOnStation(id, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/on-station`, data, token));
  },
  updateInstallation(id, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/installation`, data, token));
  },
  getFulfillment(id, token) {
    return api.getWithAuth(`/admin/charging-stations/${id}/fulfillment`, token);
  },
  getDeployments(id, token) {
    return api.getWithAuth(`/admin/charging-stations/${id}/deployments`, token);
  },
  createShipment(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/shipments`, data, token));
  },
  shipmentAction(id, exportId, action, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/shipments/${exportId}/${action}`, data, token));
  },
  deploymentAction(id, deploymentId, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/deployments/${deploymentId}/actions`, data, token));
  },
  createDirectFromProposal(proposalId, reason, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(
      `/admin/charging-stations/from-proposal/${proposalId}`,
      { reason },
      token
    ));
  },
  getTaskCounts(token) {
    return api.getWithAuth('/admin/charging-stations/task-counts', token);
  },
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/charging-stations${qs}`, token);
  },
  getDetail(id, token) {
    return api.getWithAuth(`/admin/charging-stations/${id}`, token);
  },
  getDeletePreview(id, token) {
    return api.getWithAuth(`/admin/charging-stations/${id}/delete-preview`, token);
  },
  deleteOnStation(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/delete`, data || {}, token));
  },
  cancelOnStation(id, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/cancel`, {}, token));
  },
  restoreOnStation(id, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/restore`, {}, token));
  },
  update(id, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}`, data || {}, token));
  },
  getCommitments(id, token) {
    return api.getWithAuth(`/admin/charging-stations/${id}/commitments`, token);
  },
  updateCommitments(id, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/commitments`, data, token));
  },
  startContractSigning(id, token, data = {}) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/contract/start`, data, token));
  },
  completeContract(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/contract/complete`, data, token));
  },
  startInfrastructure(id, type, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/infrastructure/${type}/start`, {}, token));
  },
  updateInfrastructure(id, type, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/infrastructure/${type}/status`, data, token));
  },
  updateInfrastructureConfirmation(id, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/infrastructure-confirmation`, data, token));
  },
  completeInfrastructure(id, type, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/infrastructure/${type}/complete`, {}, token));
  },
  requestEarlyDelivery(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/delivery/early-request`, data || {}, token));
  },
  extendDeadline(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/deadline/extend`, data || {}, token));
  },
  createDeliveryExport(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/delivery/export`, data || {}, token));
  },
  confirmDelivery(id, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/delivery/confirm`, {}, token));
  },
  startInstallation(id, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/installation/start`, {}, token));
  },
  completeInstallation(id, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/installation/complete`, {}, token));
  },
  updateAcceptanceResult(id, result, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/acceptance/result`, { result }, token));
  },
  async previewBulkAcceptance(token) {
    try {
      const response = await fetch(`${API_URL}/admin/charging-stations/acceptance/bulk/preview`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20000),
      });
      handleUnauthorized(response);
      return await response.json();
    } catch {
      throw new Error('Không tải được bản xem trước. Vui lòng tải lại.');
    }
  },
  executeBulkAcceptance(data, token) {
    return runChargingStationTaskMutation(async () => {
      try {
        const response = await fetch(`${API_URL}/admin/charging-stations/acceptance/bulk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(data),
          signal: AbortSignal.timeout(20000),
        });
        handleUnauthorized(response);
        if (response.status < 500 && response.headers.get('content-type')?.includes('json')) return await response.json();
      } catch {}
      throw new Error('Chưa nhận được kết quả của lô này. Bấm Thử lại để tiếp tục an toàn.');
    });
  },
  completeConfiguration(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/configuration/complete`, data || {}, token));
  },
  markOnStationActive(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/on-station/mark-active`, data || {}, token));
  },
  changeStatus(id, data, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/status`, data || {}, token));
  },
  updateAcceptance(id, data, token) {
    return runChargingStationTaskMutation(() => api.putWithAuth(`/admin/charging-stations/${id}/acceptance`, data || {}, token));
  },
  setAcceptanceFile(id, fileId, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/acceptance-file`, { file_id: fileId }, token));
  },
  addAcceptanceImages(id, fileIds, token) {
    return runChargingStationTaskMutation(() => api.postWithAuth(`/admin/charging-stations/${id}/acceptance-images`, { file_ids: fileIds }, token));
  },
  removeAcceptanceImage(id, fileId, token) {
    return runChargingStationTaskMutation(() => api.deleteWithAuth(`/admin/charging-stations/${id}/acceptance-images/${fileId}`, token));
  }
};

export const chargingStationCareService = {
  list(id, token) {
    return api.getWithAuth(`/admin/charging-stations/${id}/care-logs`, token);
  },
  create(id, data, token) {
    return api.postWithAuth(`/admin/charging-stations/${id}/care-logs`, data || {}, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/admin/charging-stations/care-logs/${id}`, data || {}, token);
  },
  remove(id, token) {
    return api.deleteWithAuth(`/admin/charging-stations/care-logs/${id}`, token);
  }
};

export const proposalSignatureService = {
  recoveryHistory(id, documentId, token) {
    return api.getWithAuth(`/admin/proposal-signatures/${id}/documents/${documentId}/recovery`, token);
  },
  createRecovery(id, documentId, reason, token, source = {}) {
    return api.postWithAuth(`/admin/proposal-signatures/${id}/documents/${documentId}/recovery`, { reason, ...source }, token);
  },
  recoveryStatus(id, documentId, recoveryId, token) {
    return api.getWithAuth(`/admin/proposal-signatures/${id}/documents/${documentId}/recovery/${recoveryId}`, token);
  },
  recoveryPreview(id, documentId, recoveryId, data, token) {
    return api.putWithAuth(`/admin/proposal-signatures/${id}/documents/${documentId}/recovery/${recoveryId}`, data, token);
  },
  activateRecovery(id, documentId, recoveryId, data, token) {
    return api.postWithAuth(`/admin/proposal-signatures/${id}/documents/${documentId}/recovery/${recoveryId}/activate`, data, token);
  },
  signatureRepairStatus(id, configId, token) {
    return api.getWithAuth(`/admin/proposal-signatures/${id}/signature-repair/${configId}`, token);
  },
  repairSignature(id, configId, reason, token) {
    return api.postWithAuth(`/admin/proposal-signatures/${id}/signature-repair/${configId}`, { reason }, token);
  },
  completeSigning(id, data, token) {
    return runProposalTaskMutation(async () => {
      const response = await api.postWithAuth(`/admin/proposal-signatures/${id}/complete-signing`, data, token);
      if (!response?.success) throw new Error(response?.message || 'Không thể xác nhận hoàn tất ký');
      return response;
    });
  },
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/proposal-signatures${qs}`, token);
  },
  getFilterOptions(tab, token) {
    const params = new URLSearchParams({ tab });
    return api.getWithAuth(`/admin/proposal-signatures/filter-options?${params}`, token);
  },
  getDetail(id, token) {
    return api.getWithAuth(`/admin/proposal-signatures/${id}`, token);
  },
  setChairmanPrinted(id, data, token) {
    return api.putWithAuth(`/admin/proposal-signatures/${id}/chairman-print`, data, token);
  },
  updateChairmanFiles(id, data, token) {
    return api.putWithAuth(`/admin/proposal-signatures/${id}/chairman-files`, data, token);
  },
  async downloadAllFiles(id, token) {
    const response = await fetch(`${API_URL}/admin/proposal-signatures/${id}/download-all-files`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    handleUnauthorized(response);
    if (!response.ok) {
      const body = await parseJsonSafe(response);
      throw new Error(body?.message || 'Không tải được toàn bộ file');
    }
    return {
      blob: await response.blob(),
      filename: parseDispositionFilename(response.headers.get('Content-Disposition')) || 'BCDX_files.zip'
    };
  },
  sign(id, token, documentId) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-signatures/${id}/sign`, documentId ? { document_id: documentId } : {}, token));
  },
  signInitials(id, token, documentId) {
    return runProposalTaskMutation(() => api.postWithAuth(
      `/admin/proposal-signatures/${id}/sign-initials`,
      { document_id: documentId },
      token
    ));
  },
  reject(id, data, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-signatures/${id}/reject`, data || {}, token));
  },
  requestRework(id, data, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-signatures/${id}/request-rework`, data || {}, token));
  },
  uploadSignedFile(id, data, token) {
    return runProposalTaskMutation(() => api.postWithAuth(`/admin/proposal-signatures/${id}/signed-file`, data || {}, token));
  },
  getExportFile(id, token) {
    return api.getWithAuth(`/admin/proposal-signatures/${id}/export`, token);
  },
  async downloadSignedDocument(id, token, options = {}) {
    let query = options.chairman ? (options.fileId ? `?file_id=${encodeURIComponent(options.fileId)}` : '')
      : options.auto ? '?auto=1' : options.all ? '?all=1' : options.documentId ? `?document_id=${encodeURIComponent(options.documentId)}` : '';
    if (options.format === 'pdf') query += `${query ? '&' : '?'}format=pdf`;
    const endpoint = options.chairman ? 'chairman-files' : 'signed-document';
    const response = await fetch(`${API_URL}/admin/proposal-signatures/${id}/${endpoint}${query}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    handleUnauthorized(response);
    if (!response.ok) {
      let message = 'Không tải được file BCĐX đã ký';
      const body = await parseJsonSafe(response);
      if (body?.message) message = body.message;
      throw new Error(message);
    }
    if (options.format === 'pdf' && !response.headers.get('Content-Type')?.includes('application/pdf')) {
      throw new Error('Không nhận được PDF để in BCĐX');
    }
    const contentDisposition = response.headers.get('Content-Disposition') || '';
    const extension = response.headers.get('Content-Type')?.includes('zip') ? '.zip' : response.headers.get('Content-Type')?.includes('pdf') ? '.pdf' : '.docx';
    return {
      blob: await response.blob(),
      filename: parseDispositionFilename(contentDisposition) || `BCDX${extension}`
    };
  }
};

export const proposalReviewService = {
  getAll(queryString, token) {
    const qs = queryString ? (queryString.startsWith('?') ? queryString : `?${queryString}`) : '';
    return api.getWithAuth(`/admin/proposal-reviews${qs}`, token);
  },
  getDetail(id, token) {
    return api.getWithAuth(`/admin/proposal-reviews/${id}`, token);
  },
  requestRegrade(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-reviews/${id}/request-regrade`, data || {}, token));
  },
  toTgd(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-reviews/${id}/to-tgd`, data || {}, token));
  },
  cancel(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-reviews/${id}/cancel`, data || {}, token));
  },
  approve(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-reviews/${id}/approve`, data || {}, token));
  },
  reject(id, data, token) {
    return runProposalTaskMutation(() => api.putWithAuth(`/admin/proposal-reviews/${id}/reject`, data || {}, token));
  }
};

export const myProposalService = {
  getAll(status, token) {
    const query = status ? `?status=${status}` : '';
    return api.getWithAuth(`/my-proposals${query}`, token);
  },
  getAllWithParams(queryString, token) {
    return api.getWithAuth(`/my-proposals?${queryString}`, token);
  },
  create(data, token, formId) {
    const q = formId ? `?formId=${formId}` : '';
    return api.postWithAuth(`/proposals${q}`, data, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/my-proposals/${id}`, data, token);
  },
  delete(id, token) {
    return api.deleteWithAuth(`/my-proposals/${id}`, token);
  },
  duplicates(minM, maxM, token) {
    return api.getWithAuth(`/my-proposals/duplicates?min_m=${minM}&max_m=${maxM}`, token);
  },
  confirmInfo(id, token) {
    return api.postWithAuth(`/my-proposals/${id}/confirm-info`, {}, token);
  },
  reopenInfo(id, token) {
    return api.postWithAuth(`/my-proposals/${id}/reopen-info`, {}, token);
  },
  extendDeadline(id, data, token) {
    return api.postWithAuth(`/my-proposals/${id}/extend-deadline`, data || {}, token);
  },
  extendInfo(id, token) {
    return api.getWithAuth(`/my-proposals/${id}/extend-info`, token);
  },
  uploadReport(id, data, token) {
    return api.postWithAuth(`/my-proposals/${id}/report`, data || {}, token);
  }
};

export const profileService = {
  update(data, token) {
    return api.putWithAuth('/auth/profile', data, token);
  }
};

export const adminUserService = {
  getAll(token) {
    return api.getWithAuth('/admin/users', token);
  },
  getAllWithParams(queryString, token) {
    return api.getWithAuth(`/admin/users?${queryString}`, token);
  },
  getOptions(token) {
    return api.getWithAuth('/admin/users/options/all', token);
  },
  getById(id, token) {
    return api.getWithAuth(`/admin/users/${id}`, token);
  },
  create(user, token) {
    return api.postWithAuth('/admin/users', user, token);
  },
  update(id, user, token) {
    return api.putWithAuth(`/admin/users/${id}`, user, token);
  },
  delete(id, token) {
    return api.deleteWithAuth(`/admin/users/${id}`, token);
  },
  toggleLock(id, token) {
    return api.patchWithAuth(`/admin/users/${id}/lock`, {}, token);
  },
  changeRole(id, role, token) {
    return api.patchWithAuth(`/admin/users/${id}/role`, { role }, token);
  },
  changePassword(id, password, token, oldPassword) {
    return api.patchWithAuth(`/admin/users/${id}/password`, oldPassword ? { password, old_password: oldPassword } : { password }, token);
  }
};

export const sessionAdminService = {
  getAll(params, token) {
    return api.getWithAuth(`/admin/auth-sessions?${new URLSearchParams(params)}`, token);
  },
  revoke(id, userId, token) {
    return api.postWithAuth(`/admin/auth-sessions/${id}/revoke`, { user_id: userId }, token);
  },
  revokeAll(userId, expectedVersion, token) {
    return api.postWithAuth(`/admin/auth-sessions/users/${userId}/revoke-all`, { expected_version: expectedVersion }, token);
  },
};

export const securityAuditService = {
  events(params, token) {
    return api.getWithAuth(`/admin/security-audit/events?${new URLSearchParams(params)}`, token);
  },
  metrics(token) {
    return api.getWithAuth('/admin/security-audit/metrics', token);
  },
  alerts(params, token) {
    return api.getWithAuth(`/admin/security-audit/alerts?${new URLSearchParams(params)}`, token);
  },
  reviewAlert(id, state, expectedVersion, token) {
    return api.postWithAuth(`/admin/security-audit/alerts/${id}/review`, { state, expected_version: expectedVersion }, token);
  },
};

export const authService = {
  login(identifier, password, remember = false) {
    return api.post('/auth/login', { email: identifier, password, remember });
  },
  register(full_name, email, phone, password) {
    return api.post('/auth/register', { full_name, email, phone, password });
  },
  fetchUser(token) {
    return api.getWithAuth('/auth/me', token);
  }
};

export const mapService = {
  resolveMapUrl(url) {
    return api.post('/map/resolve-map-url', { url });
  }
};

export const geocodeService = {
  reverse(lat, lng) {
    return api.post('/geocode/reverse', { lat, lng });
  },
  getConfig(token) {
    return api.getWithAuth('/admin/geocode-config', token);
  },
  updateConfig(data, token) {
    return api.putWithAuth('/admin/geocode-config', data, token);
  },
  test(data, token) {
    return api.postWithAuth('/admin/geocode-config/test', data, token);
  }
};

export const dashboardService = {
  getStats(token) {
    return api.getWithAuth('/admin/dashboard', token);
  }
};

export const fieldDefinitionService = {
  getAll(queryString, token) {
    const query = queryString ? `?${queryString}` : '';
    return dedupGetWithAuth(`/field-definitions${query}`, token);
  },
  getById(id, token) {
    return api.getWithAuth(`/field-definitions/${id}`, token);
  },
  getByEntity(entity) {
    return dedupGet(`/field-definitions/entity/${entity}`);
  },
  create(data, token) {
    return api.postWithAuth('/field-definitions', data, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/field-definitions/${id}`, data, token);
  },
  delete(id, token) {
    return api.deleteWithAuth(`/field-definitions/${id}`, token);
  },
  updateStatus(id, status, token) {
    return api.patchWithAuth(`/field-definitions/${id}/status`, { status }, token);
  },
  setLock(id, locked, token) {
    return api.patchWithAuth(`/field-definitions/${id}/lock`, { locked }, token);
  }
};

export const formService = {
  getAll(queryString, token) {
    const query = queryString ? `?${queryString}` : '';
    return api.getWithAuth(`/forms${query}`, token);
  },
  getById(id) {
    return api.get(`/forms/${id}`);
  },
  getByEntityAndPurpose(entity, purpose) {
    return dedupGet(`/forms/by-entity-purpose?entity=${entity}&purpose=${purpose}`);
  },
  getQuickCreate(entity, token) {
    return api.getWithAuth(`/forms/quick-create?entity=${entity}`, token);
  },
  create(data, token) {
    return api.postWithAuth('/forms', data, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/forms/${id}`, data, token);
  },
  delete(id, token) {
    return api.deleteWithAuth(`/forms/${id}`, token);
  },
  syncPreview(id, token) {
    return api.getWithAuth(`/forms/${id}/sync-preview`, token);
  },
  syncFromCreate(id, token) {
    return api.postWithAuth(`/forms/${id}/sync-from-create`, {}, token);
  }
};

export const formFieldService = {
  getByForm(formId) {
    return api.get(`/forms/${formId}/fields`);
  },
  add(formId, data, token) {
    return api.postWithAuth(`/forms/${formId}/fields`, data, token);
  },
  update(formId, id, data, token) {
    return api.putWithAuth(`/forms/${formId}/fields/${id}`, data, token);
  },
  remove(formId, id, token) {
    return api.deleteWithAuth(`/forms/${formId}/fields/${id}`, token);
  },
  reorder(formId, items, token) {
    return api.putWithAuth(`/forms/${formId}/fields/reorder`, { items }, token);
  }
};

export const viewService = {
  getAll(queryString, token) {
    const query = queryString ? `?${queryString}` : '';
    return api.getWithAuth(`/views${query}`, token);
  },
  getById(id) {
    return api.get(`/views/${id}`);
  },
  create(data, token) {
    return api.postWithAuth('/views', data, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/views/${id}`, data, token);
  },
  delete(id, token) {
    return api.deleteWithAuth(`/views/${id}`, token);
  }
};

export const reportService = {
  getPipeline(params, token) {
    const qs = params ? new URLSearchParams(params).toString() : '';
    return api.getWithAuth(`/admin/reports/pipeline${qs ? `?${qs}` : ''}`, token);
  },
  getLead360(id, token) {
    return api.getWithAuth(`/admin/reports/lead/${id}`, token);
  },
  updateConfig(widgets, token) {
    return api.putWithAuth('/admin/reports/config', { widgets }, token);
  },
  getLead360Config(token) {
    return api.getWithAuth('/admin/reports/config?dashboard=lead360', token);
  },
  updateLead360Config(sections, token) {
    return api.putWithAuth('/admin/reports/config?dashboard=lead360', { sections }, token);
  },
  getConfig(token) {
    return api.getWithAuth('/admin/reports/config', token);
  },
  getMetrics(token) {
    return api.getWithAuth('/admin/reports/metrics', token);
  },
  getLeadDetails(params, token) {
    const qs = params ? new URLSearchParams(params).toString() : '';
    return api.getWithAuth(`/admin/reports/lead-details${qs ? `?${qs}` : ''}`, token);
  },
  getStageDurations(params, token) {
    const qs = params ? new URLSearchParams(params).toString() : '';
    return api.getWithAuth(`/admin/reports/stage-durations${qs ? `?${qs}` : ''}`, token);
  },
};

export const builderService = {
  getDatasets(token) {
    return api.getWithAuth('/admin/reports/builder/datasets', token);
  },
  previewWidget(widget, token) {
    return api.postWithAuth('/admin/reports/builder/preview', { widget }, token);
  },
  listDashboards(token) {
    return api.getWithAuth('/admin/reports/builder/dashboards', token);
  },
  createDashboard(body, token) {
    return api.postWithAuth('/admin/reports/builder/dashboards', body, token);
  },
  getDashboard(id, token) {
    return api.getWithAuth(`/admin/reports/builder/dashboards/${id}`, token);
  },
  updateDashboard(id, body, token) {
    return api.putWithAuth(`/admin/reports/builder/dashboards/${id}`, body, token);
  },
  deleteDashboard(id, token) {
    return api.deleteWithAuth(`/admin/reports/builder/dashboards/${id}`, token);
  },
};

export const viewFieldService = {
  getByView(viewId) {
    return api.get(`/views/${viewId}/fields`);
  },
  add(viewId, data, token) {
    return api.postWithAuth(`/views/${viewId}/fields`, data, token);
  },
  update(viewId, id, data, token) {
    return api.putWithAuth(`/views/${viewId}/fields/${id}`, data, token);
  },
  remove(viewId, id, token) {
    return api.deleteWithAuth(`/views/${viewId}/fields/${id}`, token);
  },
  reorder(viewId, items, token) {
    return api.putWithAuth(`/views/${viewId}/fields/reorder`, { items }, token);
  }
};

export const dynamicService = {
  getFormConfig(entity, formId) {
    return dedupGet(`/dynamic/${entity}/form/${formId}`);
  },
  getViewConfig(entity, viewId) {
    return dedupGet(`/dynamic/${entity}/view/${viewId}`);
  },
  validate(entity, data, token) {
    return api.postWithAuth(`/dynamic/${entity}/validate`, data, token);
  }
};

export const excelService = {
  async getViews(entity, token) {
    const res = await fetch(`${API_URL}/admin/excel/views?entity=${encodeURIComponent(entity)}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) throw new Error('Không tải được danh sách bộ cột');
    return res.json();
  },

  async downloadBlob(url, token, filename) {
    const response = await api.downloadWithAuth(url, token);

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const isExcel = contentType.includes('spreadsheetml')
      || contentType.includes('ms-excel')
      || contentType.includes('octet-stream');

    if (!isExcel) {
      let message = `Máy chủ trả về định dạng không phải Excel (${contentType || 'không rõ định dạng'})`;
      try {
        const text = await response.text();
        if (/^\s*</.test(text)) {
          message = 'Máy chủ trả về trang HTML thay vì file Excel — kiểm tra cấu hình proxy /api (backend có chạy không?).';
        } else {
          const err = JSON.parse(text);
          if (err && err.message) message = err.message;
        }
      } catch { /* silent */ }
      throw new Error(message);
    }

    return saveDownloadResponse(response, filename);
  },

  async exportData(entity, token, filters = {}) {
    const params = new URLSearchParams(filters.proposalQuery || '');
    if (filters.search) params.append('search', filters.search);
    if (Array.isArray(filters.status)) filters.status.forEach((value) => params.append('status', value));
    else if (filters.status) params.append('status', filters.status);
    if (filters.layout) params.append('layout', filters.layout);
    if (filters.formId) params.append('formId', filters.formId);
    if (filters.purpose) params.append('purpose', filters.purpose);
    if (filters.viewId) params.append('viewId', filters.viewId);
    if (filters.viewIds && filters.viewIds.length) params.append('viewIds', filters.viewIds.join(','));
    // Filter chi tiết trang Leads (backend entity khác bỏ qua param lạ)
    ['stage', 'source', 'province', 'region', 'customer_classification', 'sales_outcome',
      'assigned_user_id', 'assigned_department', 'date_from', 'date_to', 'date_field'].forEach((k) => {
      if (filters[k] !== undefined && filters[k] !== null && String(filters[k]).trim() !== '') {
        params.append(k, filters[k]);
      }
    });
    const query = params.toString() ? `?${params.toString()}` : '';
    await this.downloadBlob(`/admin/excel/export/${entity}${query}`, token, `${fileStamp()}_export_${entity}.xlsx`);
  },

  async exportDataByModel(entity, token, filters = {}) {
    const params = new URLSearchParams(filters.proposalQuery || '');
    if (filters.search) params.append('search', filters.search);
    if (Array.isArray(filters.status)) filters.status.forEach((value) => params.append('status', value));
    else if (filters.status) params.append('status', filters.status);
    const query = params.toString() ? `?${params.toString()}` : '';
    await this.downloadBlob(`/admin/excel/export/${entity}/by-model${query}`, token, `${fileStamp()}_export_${entity}_mo_hinh.xlsx`);
  },

  async exportMyProposals(token, filters = {}) {
    const params = new URLSearchParams();
    if (filters.search) params.append('search', filters.search);
    if (filters.status) params.append('status', filters.status);
    if (filters.layout) params.append('layout', filters.layout);
    if (filters.formId) params.append('formId', filters.formId);
    const query = params.toString() ? `?${params.toString()}` : '';
    await this.downloadBlob(`/my-proposals/export${query}`, token, `${fileStamp()}_export_station_proposals.xlsx`);
  },

  getCustomExportCatalog(token) {
    return api.getWithAuth('/admin/excel/custom/catalog', token);
  },

  previewCustomExport(token, payload) {
    return api.postWithAuth('/admin/excel/custom/preview', payload, token);
  },

  async exportCustomData(token, payload) {
    const response = await fetch(`${API_URL}/admin/excel/custom/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });
    handleUnauthorized(response);
    if (!response.ok) {
      let message = `Xuất Excel thất bại (HTTP ${response.status})`;
      try {
        const error = await response.json();
        if (error?.message) message = error.message;
      } catch { /* response may not be JSON */ }
      throw new Error(message);
    }

    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('spreadsheetml')) {
      throw new Error(`Máy chủ trả về định dạng không phải Excel (${contentType || 'không rõ định dạng'})`);
    }
    const filename = parseDispositionFilename(response.headers.get('content-disposition'))
      || `${fileStamp()}_export_de_xuat.xlsx`;
    const blob = await response.blob();
    const objectUrl = window.URL.createObjectURL(blob);
    triggerDownload(objectUrl, filename);
    setTimeout(() => {
      try { window.URL.revokeObjectURL(objectUrl); } catch { /* browser cleanup */ }
    }, 30000);
    return filename;
  },

  async exportDuplicatesBlob(url, body, token, filename) {
    const response = await fetch(`${API_URL}${url}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      let message = 'Export thất bại';
      try {
        const err = await response.json();
        if (err.message) message = err.message;
      } catch { /* silent */ }
      throw new Error(message);
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('spreadsheetml') && !contentType.includes('ms-excel') && !contentType.includes('octet-stream')) {
      throw new Error('Máy chủ trả về định dạng không phải Excel');
    }

    const serverName = parseDispositionFilename(response.headers.get('content-disposition')) || filename;
    const blob = await response.blob();
    const objUrl = window.URL.createObjectURL(blob);
    triggerDownload(objUrl, serverName);
    setTimeout(() => { try { window.URL.revokeObjectURL(objUrl); } catch { /* silent */ } }, 30000);
    return serverName;
  },

  async downloadTemplate(entity, token, opts = {}) {
    const params = new URLSearchParams({ entity });
    if (opts.viewId) params.append('viewId', opts.viewId);
    if (opts.viewIds && opts.viewIds.length) params.append('viewIds', opts.viewIds.join(','));
    if (opts.usage) params.append('usage', opts.usage);
    await this.downloadBlob(`/admin/excel/template?${params.toString()}`, token, `template_${entity}.xlsx`);
  },

  async downloadTemplateByModel(entity, token) {
    const params = new URLSearchParams({ entity });
    await this.downloadBlob(`/admin/excel/template/by-model?${params.toString()}`, token, `template_${entity}_mo_hinh_dau_tu.xlsx`);
  },

  previewImport(entity, file, token, opts = {}) {
    const params = new URLSearchParams({ entity });
    if (opts.viewId) params.append('viewId', opts.viewId);
    if (opts.usage) params.append('usage', opts.usage);
    if (opts.checkDuplicate === false) params.append('checkDuplicate', 'false');
    if (opts.checkIntraFile === false) params.append('checkIntraFile', 'false');
    const formData = new FormData();
    formData.append('file', file);
    return api.uploadWithAuth(`/admin/excel/import/preview?${params.toString()}`, formData, token);
  },

  confirmImport(entity, rows, token, opts = {}) {
    return api.postWithAuth('/admin/excel/import/confirm', {
      entity, rows, viewId: opts.viewId || null, jobId: opts.jobId || null,
      geocode: opts.geocode !== false,
      checkDuplicate: opts.checkDuplicate !== false,
      checkIntraFile: opts.checkIntraFile !== false,
      fileName: opts.fileName || null,
      columns: Array.isArray(opts.columns) ? opts.columns : null
    }, token);
  },

  getImportProgress(jobId, token) {
    return api.getWithAuth(`/admin/excel/import/progress/${encodeURIComponent(jobId)}`, token);
  },

  async exportDataList(listId, token) {
    await this.downloadBlob(`/admin/data-lists/${listId}/export`, token, `datalist_${listId}.xlsx`);
  },

  previewDataListImport(listId, file, token) {
    const formData = new FormData();
    formData.append('file', file);
    return api.uploadWithAuth(`/admin/data-lists/${listId}/import/preview`, formData, token);
  },

  confirmDataListImport(listId, rows, token) {
    return api.postWithAuth(`/admin/data-lists/${listId}/import/confirm`, { rows }, token);
  },
};

export const historicalOnImportService = {
  downloadTemplate(token) {
    return excelService.downloadBlob('/admin/historical-on-import/template', token, 'import_tram_cu.xlsx');
  },
  preview(file, token) {
    const formData = new FormData();
    formData.append('file', file);
    return api.uploadWithAuth('/admin/historical-on-import/preview', formData, token);
  },
  confirm(file, proof, token) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('proof', proof);
    return api.uploadWithAuth('/admin/historical-on-import/confirm', formData, token);
  }
};

export const dataListService = {
  getAll(params, token) {
    return api.getWithAuth(`/admin/data-lists?${params}`, token);
  },
  getById(id, token, params = '') {
    const query = params ? `?${params}` : '';
    if (!token) return api.get(`/data-lists/${id}${query}`);
    return api.getWithAuth(`/admin/data-lists/${id}${query}`, token);
  },
  getChildren(id, column, parentColumn, parentValue) {
    const q = `column=${encodeURIComponent(column)}&parent_column=${encodeURIComponent(parentColumn)}&parent_value=${encodeURIComponent(parentValue ?? '')}`;
    return api.get(`/data-lists/${id}/children?${q}`);
  },
  create(data, token) {
    return api.postWithAuth('/admin/data-lists', data, token);
  },
  update(id, data, token) {
    return api.putWithAuth(`/admin/data-lists/${id}`, data, token);
  },
  remove(id, token) {
    return api.deleteWithAuth(`/admin/data-lists/${id}`, token);
  },
  addRows(id, rows, token) {
    return api.postWithAuth(`/admin/data-lists/${id}/rows`, { rows }, token);
  },
  updateRow(id, rowId, data, token) {
    return api.putWithAuth(`/admin/data-lists/${id}/rows/${rowId}`, { data }, token);
  },
  deleteRow(id, rowId, token) {
    return api.deleteWithAuth(`/admin/data-lists/${id}/rows/${rowId}`, token);
  }
};

export const formulaService = {
  validate(expression, fields, token) {
    return api.postWithAuth('/formulas/validate', { expression, fields }, token);
  },
  preview(expression, scope = {}, token) {
    return api.postWithAuth('/formulas/preview', { expression, scope }, token);
  },
  previewPost(expression, metadata, scope = {}, token) {
    return api.postWithAuth('/formulas/preview', { expression, metadata, scope }, token);
  }
};

export const notificationService = {
  getAll(page = 1, limit = 20, token) {
    return api.getWithAuth(`/notifications?page=${page}&limit=${limit}`, token);
  },
  unreadCount(token) {
    return api.getWithAuth('/notifications/unread-count', token);
  },
  getAllAdmin(page = 1, limit = 20, token) {
    return api.getWithAuth(`/notifications/all?page=${page}&limit=${limit}`, token);
  },
  markRead(id, token) {
    return api.putWithAuth(`/notifications/${id}/read`, {}, token);
  },
  markAllRead(token) {
    return api.putWithAuth('/notifications/read-all', {}, token);
  }
};

export const importJobService = {
  list(filters, token) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') params.set(k, v);
    });
    return api.getWithAuth(`/admin/excel/import/jobs?${params.toString()}`, token);
  },
  getById(id, token) {
    return api.getWithAuth(`/admin/excel/import/jobs/${encodeURIComponent(id)}`, token);
  },
  cancel(id, token) {
    return api.postWithAuth(`/admin/excel/import/jobs/${encodeURIComponent(id)}/cancel`, {}, token);
  },
  exportSuccess(id, token) {
    return excelService.downloadBlob(`/admin/excel/import/jobs/${encodeURIComponent(id)}/export-success`, token, `import_success.xlsx`);
  },
  exportFailed(id, token) {
    return excelService.downloadBlob(`/admin/excel/import/jobs/${encodeURIComponent(id)}/export-failed`, token, `import_failed.xlsx`);
  }
};

export const proposalLogService = {
  getAll(filters, token) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') params.set(k, v);
    });
    return api.getWithAuth(`/admin/proposal-logs?${params.toString()}`, token);
  },
  timeline(proposalId, token, { context, requestId } = {}) {
    const params = new URLSearchParams();
    if (context) params.set('context', context);
    if (requestId) params.set('requestId', requestId);
    const query = params.toString();
    return api.getWithAuth(`/admin/proposal-logs/${proposalId}/timeline${query ? `?${query}` : ''}`, token);
  },
  journeyLogs(filters, token) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') params.set(k, v);
    });
    return api.getWithAuth(`/admin/proposal-logs/journey?${params.toString()}`, token);
  }
};

export const documentService = {
  listTemplates(token) {
    return api.getWithAuth('/admin/documents/templates', token);
  },
  getTemplate(id, token) {
    return api.getWithAuth(`/admin/documents/templates/${id}`, token);
  },
  createTemplate(data, token) {
    return api.postWithAuth('/admin/documents/templates', data, token);
  },
  updateTemplate(id, data, token) {
    return api.putWithAuth(`/admin/documents/templates/${id}`, data, token);
  },
  deleteTemplate(id, token) {
    return api.deleteWithAuth(`/admin/documents/templates/${id}`, token);
  },
  listConstants(token) {
    return api.getWithAuth('/admin/documents/constants', token);
  },
  updateConstants(items, token) {
    return api.putWithAuth('/admin/documents/constants', { items }, token);
  },
  deleteConstant(key, token) {
    return api.deleteWithAuth(`/admin/documents/constants/${encodeURIComponent(key)}`, token);
  },
  listDatalists(token) {
    return api.getWithAuth('/admin/documents/datalists', token);
  },
  async exportReports(proposalIds, templateId, token) {
    const response = await fetch(`${API_URL}/admin/proposals/reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ proposalIds, templateId: templateId || undefined })
    });
    handleUnauthorized(response);
    if (!response.ok) {
      let message = 'Xuất báo cáo thất bại';
      try {
        const err = await response.json();
        if (err && err.message) message = err.message;
      } catch {}
      throw new Error(message);
    }
    const blob = await response.blob();
    let filename = 'bao-cao-de-xuat.docx';
    const disp = response.headers.get('Content-Disposition') || '';
    const m = disp.match(/filename\*=UTF-8''([^;]+)/i);
    if (m) {
      try { filename = decodeURIComponent(m[1]); } catch {}
    }
    const skipped = response.headers.get('X-Report-Skipped') || '';
    const warnings = response.headers.get('X-Report-Warnings') || '';
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return { filename, skipped, warnings: warnings ? decodeURIComponent(warnings) : '' };
  },
  listTokens(id, token) {
    return api.getWithAuth(`/admin/documents/templates/${id}/tokens`, token);
  },
  previewBlank(id, token) {
    return api.getWithAuth(`/admin/documents/templates/${id}/preview-blank`, token);
  },
  validateMapping(id, mapping, token) {
    return api.postWithAuth(`/admin/documents/templates/${id}/validate`, { mapping }, token);
  },
  getLayout(id, token) {
    return api.getWithAuth(`/admin/documents/templates/${id}/layout`, token);
  },
  async fetchLayoutPreview(id, token) {
    const response = await fetch(`${API_URL}/admin/documents/templates/${id}/layout/preview`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    handleUnauthorized(response);
    if (!response.ok) {
      let message = 'Không tải được bố cục template';
      try { const err = await response.json(); if (err && err.message) message = err.message; } catch {}
      throw new Error(message);
    }
    return response.arrayBuffer();
  },
  insertLayoutToken(id, nodeId, name, token) {
    return api.postWithAuth(`/admin/documents/templates/${id}/layout/insert`, { nodeId, name }, token);
  },
  removeLayoutToken(id, nodeId, tokenName, token) {
    return api.postWithAuth(`/admin/documents/templates/${id}/layout/remove`, { nodeId, token: tokenName }, token);
  },
  alignLayout(id, nodeId, opts, token) {
    return api.postWithAuth(`/admin/documents/templates/${id}/layout/align`, { nodeId, ...(opts || {}) }, token);
  },
  listLayoutVersions(id, token) {
    return api.getWithAuth(`/admin/documents/templates/${id}/versions`, token);
  },
  restoreLayoutVersion(id, versionId, token) {
    return api.postWithAuth(`/admin/documents/templates/${id}/versions/${versionId}/restore`, {}, token);
  },
  async fetchTemplateBytes(fileId, token) {
    const response = await fetch(`${API_URL}/files/${fileId}/download`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    handleUnauthorized(response);
    if (!response.ok) {
      let message = 'Không tải được file template';
      try {
        const err = await response.json();
        if (err && err.message) message = err.message;
      } catch {}
      throw new Error(message);
    }
    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('wordprocessingml') && !ct.includes('octet-stream') && !ct.includes('zip')) {
      throw new Error('File template không phải định dạng docx');
    }
    return response.arrayBuffer();
  },
  async fetchReportBytes(proposalId, templateId, token) {
    const response = await fetch(`${API_URL}/admin/proposals/reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ proposalIds: [proposalId], templateId: templateId || undefined })
    });
    handleUnauthorized(response);
    if (!response.ok) {
      let message = 'Xuất báo cáo thất bại';
      try {
        const err = await response.json();
        if (err && err.message) message = err.message;
      } catch {}
      throw new Error(message);
    }
    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('wordprocessingml')) throw new Error('Bản xem thử không phải file Word');
    const warningHeader = response.headers.get('X-Preview-Warnings');
    return {
      buffer: await response.arrayBuffer(),
      warnings: warningHeader ? JSON.parse(decodeURIComponent(warningHeader)) : []
    };
  },
  async uploadTemplateFile(file, token) {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch(`${API_URL}/files/upload`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: formData
    });
    handleUnauthorized(response);
    return response.json();
  }
};
