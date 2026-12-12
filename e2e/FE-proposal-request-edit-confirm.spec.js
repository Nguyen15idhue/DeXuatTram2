const { test, expect } = require('@playwright/test');

test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

const setupProposalRequestEdit = async (page, { failFirstCompletion = false } = {}) => {
  const field = {
    id: 1,
    key: 'owner_name',
    field_key: 'owner_name',
    label: 'Tên liên hệ',
    type: 'text',
    visible: true
  };
  const record = {
    id: 77,
    owner_name: 'Chủ trạm',
    status: 'REVIEWING',
    user_id: 1,
    custom_data: {},
    permissions: { canEdit: true }
  };
  const request = {
    id: 12,
    proposal_id: 77,
    request_type: 'SUPPLEMENT',
    description: 'Bổ sung thông tin liên hệ và địa chỉ.',
    status: 'OPEN',
    owner_id: 1,
    target_user_id: 1,
    can_update: true,
    can_complete: true
  };
  const calls = { update: 0, complete: 0 };
  await page.addInitScript(() => localStorage.setItem('token', 'request-edit-fixture'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();
    if (path.endsWith('/auth/me')) {
      return route.fulfill({ json: { success: true, data: { user: {
        id: 1, role: 'SUPER_ADMIN', full_name: 'Fixture'
      } } } });
    }
    if (path.includes('/field-definitions/entity/')) {
      return route.fulfill({ json: { success: true, data: [field] } });
    }
    if (path.includes('/dynamic/station_proposals/view/')) {
      return route.fulfill({ json: { success: true, data: {
        fields: [field], allFields: [field]
      } } });
    }
    if (path.endsWith('/views')) {
      return route.fulfill({ json: { success: true, data: [
        { id: 8, entity: 'station_proposals', usage: 'table', status: 'active' }
      ] } });
    }
    if (path.endsWith('/forms/by-entity-purpose')) {
      return route.fulfill({ json: { success: true, data: null } });
    }
    if (path.endsWith('/admin/proposal-requests/12/proposal') && method === 'PUT') {
      calls.update++;
      expect(route.request().postDataJSON().owner_name).toBe('Chủ trạm');
      return route.fulfill({ json: { success: true, data: record } });
    }
    if (path.endsWith('/admin/proposal-requests/12/complete') && method === 'POST') {
      calls.complete++;
      expect(route.request().postDataJSON().resolution_note).toBe(
        'Đã cập nhật thông tin theo yêu cầu.'
      );
      if (failFirstCompletion && calls.complete === 1) {
        return route.fulfill({ status: 409, json: {
          success: false, message: 'Yêu cầu đã được cập nhật đồng thời'
        } });
      }
      return route.fulfill({ json: { success: true, data: {
        id: 12, status: 'DONE', infoCompleted: { confirmed: true }
      } } });
    }
    if (path.endsWith('/admin/proposal-requests')) {
      const data = url.searchParams.get('proposal_id') === '77' ? [request] : [];
      return route.fulfill({ json: { success: true, data, pagination: {
        page: 1, limit: 200, total: data.length, totalPages: data.length ? 1 : 0
      } } });
    }
    let data = [];
    if (path.endsWith('/admin/proposals/77')) data = record;
    else if (path.endsWith('/admin/proposals')) data = [record];
    else if (path.endsWith('/filter-options')) data = { owners: [], managers: [], workScopes: [] };
    else if (path.includes('/countdown') || path.endsWith('/assistant/status')) data = {};
    return route.fulfill({ json: { success: true, data, pagination: {
      page: 1, limit: 20, total: Array.isArray(data) ? data.length : 0, totalPages: 1
    } } });
  });
  return calls;
};

test('proposal edit shows the open owner request and saves before completing it', async ({ page }) => {
  const calls = await setupProposalRequestEdit(page);
  await page.goto('/admin/proposals/edit=77');

  const popup = page.locator('.popup-detail');
  await expect(popup.getByText('Bổ sung thông tin liên hệ và địa chỉ.')).toBeVisible();
  await popup.getByRole('button', {
    name: /Lưu và xác nhận đã bổ sung thông tin/
  }).click();

  await expect(popup.getByRole('button', { name: 'Sửa', exact: true })).toBeVisible();
  expect(calls).toEqual({ update: 1, complete: 1 });
});

test('proposal edit retries request completion without resaving after a partial failure', async ({ page }) => {
  const calls = await setupProposalRequestEdit(page, { failFirstCompletion: true });
  await page.goto('/admin/proposals/edit=77');

  const popup = page.locator('.popup-detail');
  await expect(popup.getByText('Bổ sung thông tin liên hệ và địa chỉ.')).toBeVisible();
  await popup.getByRole('button', {
    name: /Lưu và xác nhận đã bổ sung thông tin/
  }).click();
  await expect(popup.getByText(/Đã lưu thông tin nhưng chưa xác nhận hoàn thành/)).toBeVisible();
  await popup.getByRole('button', { name: /Thử xác nhận lại/ }).click();

  await expect(popup.getByRole('button', { name: 'Sửa', exact: true })).toBeVisible();
  expect(calls).toEqual({ update: 1, complete: 2 });
});
