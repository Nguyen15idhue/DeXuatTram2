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

const setup = async (page, dataProgress = progress, fixture = {}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('token', 'proposal-reasons-test'));
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const proposal = { id: 101, ma_de_xuat: 'DX-101', status: 'SIGNATURE_PENDING', user_id: 1,
      review_level: 3, quy_hoach_score: 3, quy_hoach_note: 'QH hiện tại',
      phap_ly_score: 2, phap_ly_note: 'PL hiện tại', custom_data: {}, progress: dataProgress,
      permissions: {}, documents: [], signers: [], report_files: [], layout_files: [], can_view: true,
      ...fixture.proposal, fieldDefinitions: fixture.fieldDefinitions || [] };
    let data = [];
    if (path.endsWith('/auth/me')) data = { user: fixture.user || { id: 1, role: 'SUPER_ADMIN' } };
    else if (path.endsWith('/proposal-logs/101/timeline')) {
      fixture.timelineRequests?.push(url.search);
      if (fixture.timelineError) return route.fulfill({ status: 403, json: { success: false, message: 'Không có quyền xem log' } });
      data = dataProgress?.activity || [];
    }
    else if (path.endsWith('/proposal-requests/202/update-context')) {
      data = { request: { id: 202, proposal_id: 101, request_type: 'UPDATE_INFO' }, proposal, canUpdate: false };
    }
    else if (path.endsWith('/proposal-approvals/101/signer-candidates')) data = { candidates: [] };
    else if (path.endsWith('/proposal-approvals/101/signature-config')) data = { documents: [], signers: [] };
    else if (path.endsWith('/field-definitions/entity/station_proposals')) data = fixture.fieldDefinitions || [];
    else if (path.endsWith('/admin/proposals/101') || path.endsWith('/proposal-approvals/101')
      || path.endsWith('/proposal-signatures/101')) data = proposal;
    else if (path.endsWith('/proposal-reports/101/documents')) data = { documents: [] };
    else if (['/proposal-grading/101', '/proposal-reviews/101', '/proposal-layouts/101', '/proposal-reports/101']
      .some(suffix => path.endsWith(suffix))) {
      data = { proposal, progress: dataProgress, fieldDefinitions: fixture.fieldDefinitions || [], requests: dataProgress?.requests || [], permissions: {} };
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
    await expect(page.getByRole('heading', { name: 'Lịch sử chấm điểm và xem xét' })).toHaveCount(0);
    if (!['general', 'grading'].includes(kind)) {
      const assessment = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Kết quả chấm điểm và xem xét' }) });
      await expect(assessment).toContainText('QH hiện tại');
      await expect(assessment).toContainText('PL hiện tại');
      for (const text of ['Ghi chú lần đầu', 'Ghi chú chấm lại', 'Kiểm tra lại', 'Lý do trình TGĐ', 'Lý do không duyệt']) {
        await expect(assessment.getByText(text, { exact: false })).toHaveCount(0);
      }
      if (kind === 'approval') await expect(assessment.getByText('Lý do duyệt')).toBeVisible();
      else await expect(assessment.getByText('Lý do duyệt')).toHaveCount(0);
      await expect(assessment.getByText('Tác vụ tự động')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
}

test('duyệt BCĐX hiển thị tất cả lý do phê duyệt bước TGĐ theo thứ tự mới nhất', async ({ page }) => {
  const approvalProgress = { requests: [], activity: [
    { id: 7, action: 'review_approved', actor_name: 'Người duyệt cũ', reject_reason: 'Lý do cũ', created_at: '2026-01-05T00:00:00Z' },
    { id: 9, action: 'review_approved', actor_id: 42, reject_reason: 'Lý do mới\nDòng tiếp theo', created_at: '2026-01-06T00:00:00Z' },
    { id: 8, action: 'review_approved', actor_name: 'Quản trị duyệt thay', reject_reason: '', created_at: '2026-01-06T00:00:00Z' },
    { id: 10, action: 'review_to_tgd', reject_reason: 'Không phải lý do duyệt', created_at: '2026-01-07T00:00:00Z' },
  ] };
  const errors = await setup(page, approvalProgress);
  await page.goto('/admin/proposals/duyet-bcdx/101');
  const assessment = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Kết quả chấm điểm và xem xét' }) });
  const entries = assessment.locator('ol > li');
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toContainText('User #42');
  await expect(entries.nth(0)).toContainText('Lý do mới');
  await expect(entries.nth(0)).toContainText('Dòng tiếp theo');
  await expect(entries.nth(0).locator('p').nth(1)).toHaveCSS('white-space', 'pre-wrap');
  await expect(entries.nth(1)).toContainText('Quản trị duyệt thay');
  await expect(entries.nth(1)).toContainText('Không có lý do được ghi nhận.');
  await expect(entries.nth(2)).toContainText('Lý do cũ');
  await expect(assessment.getByText('Không phải lý do duyệt')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('duyệt BCĐX không suy diễn phê duyệt TGĐ khi dữ liệu cũ không có log', async ({ page }) => {
  await setup(page, { requests: [], activity: [
    { id: 1, action: 'status_change', from_status: 'TGD_REVIEW', to_status: 'DESIGNING', reject_reason: 'Không suy diễn' },
  ] });
  await page.goto('/admin/proposals/duyet-bcdx/101');
  await expect(page.getByRole('heading', { name: 'Kết quả chấm điểm và xem xét' })).toBeVisible();
  await expect(page.getByText('Phê duyệt bước Tổng Giám đốc')).toHaveCount(0);
  await expect(page.getByText('Không suy diễn')).toHaveCount(0);
});

for (const [path, context, requestId] of [
  ...pages.map(([path, context]) => [path, context]),
  ['/admin/proposals/yeu-cau-cap-nhat/202', 'request', '202'],
  ['/admin/proposals/ky-bcdx/101', 'signature'],
  ['/admin/proposals/duyet-bcdx/101/cau-hinh-ky', 'signature-config'],
]) {
  test(`${path}: xem log tại chỗ với đúng phạm vi`, async ({ page }) => {
    const timelineRequests = [];
    const errors = await setup(page, progress, { timelineRequests });
    await page.goto(path);
    await page.getByRole('button', { name: 'Xem log', exact: true }).click();
    const popup = page.getByRole('dialog');
    await expect(popup.getByText('Hoạt động đề xuất #101')).toBeVisible();
    await expect(popup.getByText('Tổng giám đốc duyệt đề xuất')).toBeVisible();
    expect(timelineRequests.length).toBeGreaterThan(0);
    for (const search of timelineRequests) {
      const query = new URLSearchParams(search);
      expect(query.get('context')).toBe(context);
      expect(query.get('requestId')).toBe(requestId || null);
    }
    await popup.getByRole('button', { name: 'Đóng', exact: true }).click();
    await expect(popup).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(path);
    expect(errors).toEqual([]);
  });
}

for (const role of ['CTV', 'NPP']) {
  test(`người ký ${role} có thể mở log trên trang trình ký`, async ({ page }) => {
    const timelineRequests = [];
    await setup(page, progress, { user: { id: 7, role }, timelineRequests });
    await page.goto('/admin/proposals/trinh-ky/101');
    await page.getByRole('button', { name: 'Xem log', exact: true }).click();
    await expect(page.getByRole('dialog').getByText('Tổng giám đốc duyệt đề xuất')).toBeVisible();
    expect(timelineRequests.every(search => new URLSearchParams(search).get('context') === 'signature')).toBe(true);
    expect(timelineRequests.length).toBeGreaterThan(0);
  });
}

test('xem log báo lỗi quyền và không làm mất ghi chú cấu hình ký', async ({ page }) => {
  const timelineRequests = [];
  await setup(page, progress, { timelineRequests, timelineError: true });
  await page.goto('/admin/proposals/duyet-bcdx/101/cau-hinh-ky');
  const note = page.getByLabel('Ghi chú của phòng Back Office (không bắt buộc)');
  await note.fill('Nháp chưa lưu');
  await page.getByRole('button', { name: 'Xem log', exact: true }).click();
  const popup = page.getByRole('dialog');
  await expect(popup.getByText('Không có quyền xem log')).toBeVisible();
  await popup.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(note).toHaveValue('Nháp chưa lưu');
  expect(timelineRequests.length).toBeGreaterThan(0);
});

test('log rỗng được báo rõ và tải lại mỗi lần mở', async ({ page }) => {
  const timelineRequests = [];
  await setup(page, { requests: [], activity: [] }, { timelineRequests });
  await page.goto('/admin/proposals/duyet-bcdx/101');
  const button = page.getByRole('button', { name: 'Xem log', exact: true });
  await button.click();
  await expect(page.getByText('Chưa có hoạt động nào được ghi')).toBeVisible();
  const firstRequestCount = timelineRequests.length;
  await page.getByRole('dialog').getByRole('button', { name: 'Đóng', exact: true }).click();
  await button.click();
  await expect(page.getByText('Chưa có hoạt động nào được ghi')).toBeVisible();
  expect(timelineRequests.length).toBeGreaterThan(firstRequestCount);
});

for (const [path, kind] of pages.filter(([, kind]) => ['grading', 'review', 'report', 'approval', 'signature'].includes(kind))) {
  test(`${kind}: tổng chi phí dự kiến định dạng dấu chấm từ chuỗi công thức`, async ({ page }) => {
    const errors = await setup(page, { requests: [], activity: [] }, {
      proposal: { tong_chi_phi: '1234567 VND' }
    });
    await page.goto(path);
    await expect(page.getByText('1.234.567 VND', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('1234567 VND', { exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

for (const [name, proposal, expected] of [
  ['chuỗi công thức có đơn vị', { tong_chi_phi: '1234567 VND' }, '1.234.567 VND'],
  ['dữ liệu lồng và phần lẻ', { custom_data: { tong_chi_phi: '1234567.8900 VND' } }, '1.234.567,8900 VND'],
  ['chi phí dự phòng', { investment_cost: 1234567 }, '1.234.567 VND'],
  ['giá trị bằng không', { tong_chi_phi: 0, investment_cost: 1234567 }, '0 VND'],
]) {
  test(`chi tiết đề xuất: tổng chi phí ${name}`, async ({ page }) => {
    const errors = await setup(page, { requests: [], activity: [] }, { proposal });
    await page.goto('/admin/proposals/chi-tiet/101');
    const summary = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Tóm tắt đề xuất' }) });
    await expect(summary.getByText(expected, { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('dữ liệu cũ không có nhật ký vẫn hiển thị kết quả hiện tại', async ({ page }) => {
  const errors = await setup(page, { requests: [], activity: [] });
  await page.goto('/admin/proposals/yeu-cau-cham-diem-lai/101');
  await expect(page.getByText('QH hiện tại')).toBeVisible();
  await expect(page.getByText('PL hiện tại')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Lịch sử chấm điểm và xem xét' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Yêu cầu bổ sung / cập nhật thông tin' })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('thiếu dữ liệu tiến trình báo lỗi thay vì hiển thị như chưa phát sinh', async ({ page }) => {
  const errors = await setup(page, null);
  await page.goto('/admin/proposals/lap-to-trinh/101');
  await expect(page.getByRole('alert')).toContainText('Không tải được lịch sử tiến trình đề xuất');
  expect(errors).toEqual([]);
});

const poleFields = ['loai_tru_nq', 'loai_tru_lk'].map(key => ({
  key, label: 'Loại trụ', type: 'table', status: 'active',
  source_config: { columns: [
    { key: 'loai_tru', label: 'Loại trụ' },
    { key: 'so_luong', label: 'Số lượng' },
    { key: 'gia_niem_yet', label: 'Giá niêm yết' },
  ] },
}));
const poleProposal = {
  mo_hinh_dau_tu: 'NQ_LK',
  loai_tru_nq: [{ loai_tru: 'DC NQ 120kW', so_luong: 2, gia_niem_yet: 1000000 }],
  custom_data: { mo_hinh_dau_tu: 'NQ_LK',
    loai_tru_lk: JSON.stringify([{ loai_tru: 'DC LK 60kW', so_luong: 3, gia_niem_yet: 2000000 }]) },
};

for (const [path, kind] of pages.filter(([, kind]) => kind !== 'grading')) {
  test(`${kind}: hiển thị đầy đủ hai bảng trụ NQ và LK, không trùng`, async ({ page }) => {
    const errors = await setup(page, progress, { proposal: poleProposal, fieldDefinitions: poleFields });
    await page.goto(path);
    for (const [label, pole, quantity] of [
      ['Loại trụ NQ', 'DC NQ 120kW', '2'],
      ['Loại trụ LK', 'DC LK 60kW', '3'],
    ]) {
      const heading = page.getByText(label, { exact: true });
      await expect(heading).toHaveCount(1);
      const table = heading.locator('..').locator('table');
      await expect(table).toBeVisible();
      await expect(table).toContainText('Giá niêm yết');
      await expect(table.locator('tbody tr')).toContainText([pole]);
      await expect(table.locator('tbody tr')).toContainText([quantity]);
    }
    expect(errors).toEqual([]);
  });
}

for (const [path, kind] of pages.filter(([, kind]) => ['report', 'approval', 'review'].includes(kind))) {
  for (const [model, label, pole, hiddenLabel] of [
    ['NQ', 'Loại trụ NQ', 'DC NQ 120kW', 'Loại trụ LK'],
    ['LK', 'Loại trụ LK', 'DC LK 60kW', 'Loại trụ NQ'],
  ]) {
    test(`${kind}: mô hình ${model} chỉ hiện bảng trụ tương ứng`, async ({ page }) => {
      const errors = await setup(page, progress, {
        proposal: { ...poleProposal, mo_hinh_dau_tu: model, chinh_sach_nq: 'Chính sách riêng NQ_LK' },
        fieldDefinitions: [...poleFields, { key: 'chinh_sach_nq', label: 'Chính sách NQ_LK', type: 'text', status: 'active' }],
      });
      await page.goto(path);
      const heading = page.getByText(label, { exact: true });
      await expect(heading).toHaveCount(1);
      const table = heading.locator('..').locator('table');
      await expect(table).toBeVisible();
      await expect(table).toContainText(pole);
      await expect(page.getByText(hiddenLabel, { exact: true })).toHaveCount(0);
      await expect(page.getByText('Chính sách NQ_LK', { exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
}

test('lập tờ trình báo dữ liệu bảng trụ NQ không đúng định dạng', async ({ page }) => {
  const errors = await setup(page, progress, {
    proposal: { ...poleProposal, mo_hinh_dau_tu: 'NQ', loai_tru_nq: '{invalid' },
    fieldDefinitions: poleFields,
  });
  await page.goto('/admin/proposals/lap-to-trinh/101');
  await expect(page.getByText('Không thể hiển thị bảng do dữ liệu không đúng định dạng.')).toBeVisible();
  expect(errors).toEqual([]);
});

test('duyệt BCĐX không hiện bảng trụ LK khi chưa có dữ liệu', async ({ page }) => {
  const errors = await setup(page, progress, {
    proposal: { ...poleProposal, mo_hinh_dau_tu: 'LK', custom_data: { loai_tru_lk: [] } },
    fieldDefinitions: poleFields,
  });
  await page.goto('/admin/proposals/duyet-bcdx/101');
  await expect(page.getByRole('heading', { name: 'Thông tin đã nhập khi tạo đề xuất' })).toBeVisible();
  await expect(page.getByText('Loại trụ LK', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('trình ký không hiện bảng NQ_LK cho mô hình khác', async ({ page }) => {
  const errors = await setup(page, progress, {
    proposal: { ...poleProposal, mo_hinh_dau_tu: 'TDT', custom_data: { ...poleProposal.custom_data, mo_hinh_dau_tu: 'TDT' } },
    fieldDefinitions: poleFields,
  });
  await page.goto('/admin/proposals/trinh-ky/101');
  await expect(page.getByText('Loại trụ NQ', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Loại trụ LK', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('trình ký báo lỗi cấu hình thiếu và dữ liệu bảng sai định dạng', async ({ page }) => {
  const errors = await setup(page, progress, {
    proposal: { ...poleProposal, loai_tru_nq: '{invalid' },
    fieldDefinitions: [poleFields[0]],
  });
  await page.goto('/admin/proposals/trinh-ky/101');
  await expect(page.getByText('Không thể hiển thị bảng do dữ liệu không đúng định dạng.')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Không có cấu hình bảng loại trụ hợp lệ.' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('trình ký hiển thị rõ bảng trụ trống', async ({ page }) => {
  const errors = await setup(page, progress, {
    proposal: { ...poleProposal, loai_tru_nq: [], custom_data: { ...poleProposal.custom_data, loai_tru_lk: [] } },
    fieldDefinitions: poleFields,
  });
  await page.goto('/admin/proposals/trinh-ky/101');
  for (const label of ['Loại trụ NQ', 'Loại trụ LK']) {
    await expect(page.getByText(label, { exact: true }).locator('..')).toContainText('Chưa có dữ liệu');
  }
  expect(errors).toEqual([]);
});

test('trình ký hiển thị hai bảng trên màn hình hẹp', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await setup(page, progress, { proposal: poleProposal, fieldDefinitions: poleFields });
  await page.goto('/admin/proposals/trinh-ky/101');
  for (const label of ['Loại trụ NQ', 'Loại trụ LK']) {
    const table = page.getByText(label, { exact: true }).locator('..').locator('table');
    await expect(table).toBeVisible();
    await expect(table.locator('..')).toHaveCSS('overflow-x', 'auto');
  }
  expect(errors).toEqual([]);
});

test('trình ký giữ giới hạn hiển thị thông tin đề xuất', async ({ page }) => {
  const errors = await setup(page, progress, {
    proposal: { ...poleProposal, can_view: false }, fieldDefinitions: poleFields,
  });
  await page.goto('/admin/proposals/trinh-ky/101');
  await expect(page.getByText('Loại trụ NQ', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Loại trụ LK', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});
