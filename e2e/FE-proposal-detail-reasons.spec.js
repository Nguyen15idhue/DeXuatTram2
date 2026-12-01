const { test, expect } = require('@playwright/test');
test.use({ baseURL: process.env.E2E_BASE_URL || 'http://localhost:5173' });

const pages = [
  ['/admin/proposals/chi-tiet/101', 'general'],
  ['/admin/proposals/danh-gia-quy-hoach/101', 'grading'],
  ['/admin/proposals/yeu-cau-cham-diem-lai/101', 'review'],
  ['/admin/proposals/danh-gia-layout/101', 'layout'],
  ['/admin/proposals/lap-to-trinh/101', 'report'],
  ['/admin/proposals/duyet-bcdx/101', 'approval'],
  ['/admin/proposals/trinh-ky/101', 'signature'],
];

const progress = {
  requests: [
    { id: 1, request_type: 'SUPPLEMENT', status: 'OPEN', round_no: 2,
      description: 'Quy hoạch: Bổ sung bản vẽ\n\nBack Office (Pháp lý): Bổ sung hồ sơ',
      requested_by_name: 'Người tạo yêu cầu', created_at: '2026-01-01T01:00:00Z' },
    { id: 2, request_type: 'REVISE_BCDX', status: 'DONE', round_no: 1,
      description: 'Sửa lại tờ trình', resolution_note: 'Đã bổ sung', created_at: '2026-01-01T02:00:00Z' },
    { id: 3, request_type: 'RE_GRADE', status: 'DONE', current_status: 'RE_GRADING',
      round_no: 1, target_title: 'Quy hoạch', description: 'Kiểm tra lại', requested_by: 3 },
    { id: 4, request_type: 'RE_GRADE', status: 'DONE', current_status: 'RE_GRADING',
      round_no: 1, target_title: 'Pháp lý', description: 'Kiểm tra lại', requested_by: 3 },
    { id: 5, request_type: 'RE_GRADE', status: 'DONE', current_status: 'GDTTKD_EVALUATING',
      description: 'Tác vụ tự động' },
  ],
  activity: [
    { id: 1, action: 'grading_updated', actor_name: 'Người chấm QH',
      created_at: '2026-01-01T00:00:00Z', changed_fields: JSON.stringify({
        quy_hoach_score: { label: 'Quy hoạch chấm điểm', old: null, new: 1 },
        quy_hoach_note: { label: 'Quy hoạch đánh giá', old: '', new: 'Ghi chú lần đầu' },
      }) },
    { id: 2, action: 'review_regrade_requested', actor_name: 'GĐTTKD', actor_id: 3,
      created_at: '2026-01-02T00:00:00Z', reject_reason: 'Kiểm tra lại',
      changed_fields: { round_no: { label: 'Lần chấm lại', new: 1 },
        departments: { label: 'Phòng cần chấm lại', new: 'QH, PL' } } },
    { id: 3, action: 'grading_updated', actor_name: 'Người chấm PL',
      created_at: '2026-01-03T00:00:00Z', changed_fields: {
        phap_ly_score: { label: 'Pháp lý chấm điểm', old: 1, new: 2 },
        phap_ly_note: { label: 'Pháp lý đánh giá', old: '', new: 'Ghi chú chấm lại' },
      } },
    { id: 4, action: 'review_to_tgd', actor_name: 'GĐTTKD', reject_reason: 'Lý do trình TGĐ', created_at: '2026-01-04T00:00:00Z' },
    { id: 5, action: 'review_approved', actor_name: 'TGĐ', reject_reason: 'Lý do duyệt', created_at: '2026-01-05T00:00:00Z' },
    { id: 6, action: 'review_rejected', actor_name: 'TGĐ', reject_reason: 'Lý do không duyệt', created_at: '2026-01-06T00:00:00Z' },
  ],
};

const setup = async (page, dataProgress = progress) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('token', 'proposal-reasons-test'));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const proposal = { id: 101, ma_de_xuat: 'DX-101', status: 'SIGNATURE_PENDING', user_id: 1,
      review_level: 3, quy_hoach_score: 3, quy_hoach_note: 'QH hiện tại',
      phap_ly_score: 2, phap_ly_note: 'PL hiện tại', custom_data: {}, progress: dataProgress,
      permissions: {}, documents: [], signers: [], report_files: [], layout_files: [] };
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: { id: 1, role: 'SUPER_ADMIN' } };
    else if (path.endsWith('/admin/proposals/101') || path.endsWith('/proposal-approvals/101')
      || path.endsWith('/proposal-signatures/101')) data = proposal;
    else if (path.endsWith('/proposal-reports/101/documents')) data = { documents: [] };
    else if (['/proposal-grading/101', '/proposal-reviews/101', '/proposal-layouts/101', '/proposal-reports/101']
      .some(suffix => path.endsWith(suffix))) {
      data = { proposal, progress: dataProgress, fieldDefinitions: [], requests: dataProgress?.requests || [], permissions: {} };
    }
    await route.fulfill({ json: { success: true, data } });
  });
  return errors;
};

for (const [path, kind] of pages) {
  test(`${kind}: yêu cầu hiện ngay sau tiến trình và lịch sử được thu gọn`, async ({ page }) => {
    const errors = await setup(page);
    await page.goto(path);
    const timeline = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Tiến trình đề xuất', exact: true }) });
    const requests = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Yêu cầu bổ sung / cập nhật thông tin' }) });
    await expect(requests).toContainText('Quy hoạch: Bổ sung bản vẽ');
    await expect(requests).toContainText('Back Office (Pháp lý): Bổ sung hồ sơ');
    expect(await timeline.evaluate(element => element.nextElementSibling?.querySelector('h2')?.textContent.trim()))
      .toBe('Yêu cầu bổ sung / cập nhật thông tin');
    await expect(requests.getByText('Sửa lại tờ trình')).toBeHidden();
    await requests.locator('summary').click();
    await expect(requests.getByText('Sửa lại tờ trình')).toBeVisible();
    await expect(requests.getByText('Đã bổ sung')).toBeVisible();
    if (!['general', 'grading'].includes(kind)) {
      const assessment = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Kết quả chấm điểm và xem xét' }) });
      await expect(assessment).toContainText('QH hiện tại');
      await expect(assessment).toContainText('PL hiện tại');
      for (const text of ['Ghi chú lần đầu', 'Ghi chú chấm lại', 'Kiểm tra lại', 'Lý do trình TGĐ', 'Lý do duyệt', 'Lý do không duyệt']) {
        await expect(assessment.getByText(text, { exact: false })).toBeVisible();
      }
      await expect(assessment.getByText('Kiểm tra lại', { exact: false })).toHaveCount(1);
      await expect(assessment.getByText('Tác vụ tự động')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
}

test('dữ liệu cũ không có nhật ký hiển thị rõ và không dựng lý do', async ({ page }) => {
  const errors = await setup(page, { requests: [], activity: [] });
  await page.goto('/admin/proposals/yeu-cau-cham-diem-lai/101');
  await expect(page.getByText('Không có dữ liệu lịch sử được ghi nhận.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Yêu cầu bổ sung / cập nhật thông tin' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('giữ cả hai phòng khi chỉ còn yêu cầu chấm lại, không gán nhầm vòng', async ({ page }) => {
  const errors = await setup(page, {
    requests: [
      { id: 11, request_type: 'RE_GRADE', current_status: 'RE_GRADING', round_no: 4,
        target_title: 'Quy hoạch', description: 'Đề nghị chấm lại', requested_by_name: 'GĐTTKD' },
      { id: 12, request_type: 'RE_GRADE', current_status: 'RE_GRADING', round_no: 4,
        target_title: 'Pháp lý', description: 'Đề nghị chấm lại', requested_by_name: 'GĐTTKD' },
    ],
    activity: [],
  });
  await page.goto('/admin/proposals/danh-gia-layout/101');
  const history = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Kết quả chấm điểm và xem xét' }) });
  await expect(history.getByText('Đề nghị chấm lại', { exact: false })).toHaveCount(2);
  await expect(history.getByText('Giao cho: Quy hoạch')).toBeVisible();
  await expect(history.getByText('Giao cho: Pháp lý')).toBeVisible();
  expect(errors).toEqual([]);
});

test('thiếu dữ liệu tiến trình báo lỗi thay vì hiển thị như chưa phát sinh', async ({ page }) => {
  const errors = await setup(page, null);
  await page.goto('/admin/proposals/lap-to-trinh/101');
  await expect(page.getByRole('alert')).toContainText('Không tải được lịch sử tiến trình đề xuất');
  expect(errors).toEqual([]);
});

test('nội dung thay đổi không đọc được không bị nhầm là không có lịch sử', async ({ page }) => {
  const errors = await setup(page, {
    requests: [],
    activity: [{ id: 8, action: 'grading_updated', changed_fields: '{invalid', actor_name: 'Người chấm' }],
  });
  await page.goto('/admin/proposals/danh-gia-layout/101');
  await expect(page.getByText('Không đọc được dữ liệu thay đổi: {invalid')).toBeVisible();
  expect(errors).toEqual([]);
});
