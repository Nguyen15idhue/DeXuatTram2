const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

test('grading detail submits 2+2 and shows the direct-report result', async ({ page }) => {
  const errors = [];
  let submitted;
  let status = 'GRADING';
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('token', 'grading-test'));
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url());
    if (pathname.endsWith('/proposal-grading/42') && route.request().method() === 'PUT') {
      submitted = route.request().postDataJSON();
      status = 'PROPOSAL_REPORT_CREATING';
      return route.fulfill({ json: { success: true,
        message: 'Đã cập nhật đánh giá — đề xuất chuyển sang Lập tờ trình BCĐX',
        data: { status, transition: { status } } } });
    }
    const data = pathname.endsWith('/auth/me') ? { user: { id: 1, role: 'SUPER_ADMIN' } }
      : pathname.endsWith('/proposal-grading/42') ? {
        proposal: { id: 42, ma_de_xuat: 'DX-42', status, quy_hoach_score: 2, phap_ly_score: null,
          custom_data: { mo_hinh_dau_tu: 'NQ', chinh_sach_nq: 'Trả thẳng' } },
        fieldDefinitions: [], progress: {}, permissions: { canGradePL: status === 'GRADING' }
      } : [];
    await route.fulfill({ json: { success: true, data } });
  });

  await page.goto('/admin/proposals/danh-gia-quy-hoach/42');
  await page.getByRole('button', { name: 'Chấm điểm', exact: true }).click();
  await page.locator('dialog select').selectOption('2');
  await page.getByRole('button', { name: 'Lưu đánh giá', exact: true }).click();
  await expect(page.getByText('Đã cập nhật đánh giá — đề xuất chuyển sang Lập tờ trình BCĐX')).toBeVisible();
  expect(submitted.phap_ly_score).toBe(2);
  await expect(page.getByRole('button', { name: 'Chấm điểm', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const [department, allowed] of [['Back Office', true], ['Phòng Chiến lược KD', false]]) {
  test(`${department} sees the correct legal grading action`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('token', 'grading-test'));
    await page.route('**/api/**', async route => {
      const { pathname } = new URL(route.request().url());
      let data = [];
      if (pathname.endsWith('/auth/me')) data = { user: { id: 8, role: 'SALES', department } };
      else if (pathname.endsWith('/proposal-grading')) data = [{
        id: 42, ma_de_xuat: 'DX-42', status: 'GRADING',
        quy_hoach_score: 2, phap_ly_score: null, custom_data: {}
      }];
      await route.fulfill({ json: { success: true, data,
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } } });
    });
    await page.goto('/admin/proposals/danh-gia-quy-hoach');
    await expect(page.getByText('DX-42')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Xem và chấm điểm' })).toHaveCount(allowed ? 1 : 0);
  });
}

test('the other department can grade or add its request while one department is waiting', async ({ page }) => {
  let grouped = false;
  let sent;
  let firstAttempt = true;
  await page.addInitScript(() => localStorage.setItem('token', 'grading-test'));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/proposal-grading/42/request-supplement')) {
      sent = route.request().postDataJSON();
      if (firstAttempt) {
        firstAttempt = false;
        return route.fulfill({ status: 409, json: { success: false, message: 'Trạng thái đã thay đổi' } });
      }
      grouped = true;
      return route.fulfill({ json: { success: true, message: 'Đã gửi yêu cầu bổ sung thông tin' } });
    }
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 8, role: 'SALES', department: 'Back Office' } };
    else if (path.endsWith('/proposal-grading/42')) data = {
      proposal: { id: 42, ma_de_xuat: 'DX-42', status: 'GRADING', quy_hoach_score: null,
        phap_ly_score: null, custom_data: {} },
      fieldDefinitions: [], progress: {}, requests: [{
        id: 7, request_type: 'SUPPLEMENT', description: grouped
          ? 'Quy hoạch: Bổ sung ảnh\n\nBack Office (Pháp lý): Bổ sung hồ sơ'
          : 'Quy hoạch: Bổ sung ảnh'
      }],
      permissions: { canGradeQH: false, canGradePL: !grouped,
        canRequestSupplement: !grouped, canRequestSupplementPL: !grouped }
    };
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/admin/proposals/danh-gia-quy-hoach/42');
  await expect(page.getByRole('button', { name: 'Chấm điểm', exact: true })).toBeVisible();
  await expect(page.getByText('Quy hoạch: Bổ sung ảnh')).toBeVisible();
  await page.getByRole('button', { name: 'Yêu cầu bổ sung thông tin' }).click();
  await page.locator('dialog textarea').fill('Bổ sung hồ sơ');
  await page.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(page.getByText('Trạng thái đã thay đổi')).toBeVisible();
  await expect(page.locator('dialog textarea')).toHaveValue('Bổ sung hồ sơ');
  await page.getByRole('button', { name: 'Gửi yêu cầu' }).click();
  await expect(page.getByText('Quy hoạch: Bổ sung ảnh Back Office (Pháp lý): Bổ sung hồ sơ')).toBeVisible();
  expect(sent).toEqual({ reason: 'Bổ sung hồ sơ', department: 'PL' });
  await expect(page.getByRole('button', { name: 'Chấm điểm', exact: true })).toHaveCount(0);
});
