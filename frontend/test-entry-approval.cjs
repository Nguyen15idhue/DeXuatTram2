const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.E2E_BASE_URL || 'http://localhost:5173';
const STORAGE_KEY = 'tmt.local-session.state';

const SESSIONS = {
  gdkv: {
    sessionId: '8f040f129b747f155a74b8d78f470a92',
    refresh:
      '8f040f129b747f155a74b8d78f470a92.-hD-KHpBRYFvK6hvtD2pG2OX-QNq7GmCabLQimmeWE0',
  },
  ctv: {
    sessionId: '534d20a2f03af58e1cfacf5ffb64bd90',
    refresh:
      '534d20a2f03af58e1cfacf5ffb64bd90.TTwqGZ3WRt39BYEybXke8ArTqJvjkW2kv-ALtE3gcZ0',
  },
};

const results = [];
const consoleErrors = [];

const log = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ` | ${extra}` : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeout = 20000, interval = 300) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await fn();
    if (value) return value;
    await sleep(interval);
  }
  return null;
}

async function openAs(browser, key, generation) {
  const sess = SESSIONS[key];
  const context = await browser.newContext();
  await context.addCookies([
    {
      name: 'tmt_refresh',
      value: sess.refresh,
      domain: 'localhost',
      path: '/api/auth/session',
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);
  await context.addInitScript(
    ({ storageKey, state }) => window.localStorage.setItem(storageKey, state),
    {
      storageKey: STORAGE_KEY,
      state: JSON.stringify({
        status: 'active',
        generation,
        sessionId: sess.sessionId,
      }),
    },
  );
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
  return { context, page };
}

async function main() {
  const browser = await chromium.launch({ headless: true });

  // ===== Part 1: CTV không thấy nút / menu duyệt =====
  try {
    const { context, page } = await openAs(browser, 'ctv', 'gen-e2e-ctv-1');
    await page.goto(`${BASE}/admin/proposals`, { waitUntil: 'domcontentloaded' });
    const row = page.locator('tr', { hasText: 'TEST_APV_0001' }).first();
    const appeared = await waitFor(() => row.isVisible().catch(() => false), 30000);
    log('CTV: hàng đề xuất hiển thị trong danh sách', !!appeared, `url=${page.url()}`);
    if (appeared) {
      const btnCount = await page.locator('button', { hasText: 'Xem và duyệt' }).count();
      log('CTV: không thấy nút "Xem và duyệt"', btnCount === 0, `count=${btnCount}`);

      await row.locator('button[title="Thao tác khác"]').click();
      const backdrop = page.locator('[data-testid="rowmenu-backdrop"]');
      const menuVisible = await waitFor(() => backdrop.isVisible().catch(() => false), 5000);
      log('CTV: menu thao tác mở được', !!menuVisible);
      const menuItem = page.locator(
        '[data-testid="rowmenu-backdrop"] + div button',
        { hasText: 'Xem và duyệt' },
      );
      const menuCount = await menuItem.count();
      log('CTV: menu không có mục "Xem và duyệt"', menuCount === 0, `count=${menuCount}`);
      await backdrop.click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
    }
    await context.close();
  } catch (e) {
    log('CTV: phần kiểm tra lỗi', false, String(e).slice(0, 200));
  }

  // ===== Part 2: GĐKV duyệt + từ chối =====
  try {
    const { context, page } = await openAs(browser, 'gdkv', 'gen-e2e-gdkv-1');
    await page.goto(`${BASE}/admin/proposals`, { waitUntil: 'domcontentloaded' });
    const rowApv = page.locator('tr', { hasText: 'TEST_APV_0001' }).first();
    const rowRej = page.locator('tr', { hasText: 'TEST_REJ_0001' }).first();
    const bothVisible = await waitFor(
      async () =>
        (await rowApv.isVisible().catch(() => false)) &&
        (await rowRej.isVisible().catch(() => false)),
      30000,
    );
    log('GĐKV: 2 hàng PENDING hiển thị', !!bothVisible, `url=${page.url()}`);

    if (bothVisible) {
      const apvText = await rowApv.innerText();
      log(
        'GĐKV: nhãn trạng thái "Mới đề xuất" (PENDING, có số thứ tự)',
        apvText.includes('Mới đề xuất'),
        apvText.replace(/\s+/g, ' ').slice(0, 120),
      );

      const inlineApv = rowApv.locator('button', { hasText: 'Xem và duyệt' });
      const inlineRej = rowRej.locator('button', { hasText: 'Xem và duyệt' });
      log(
        'GĐKV: thấy nút "Xem và duyệt" ở cả 2 hàng',
        (await inlineApv.count()) === 1 && (await inlineRej.count()) === 1,
        `apv=${await inlineApv.count()} rej=${await inlineRej.count()}`,
      );

      // --- Duyệt qua menu ⋮ ---
      await rowApv.locator('button[title="Thao tác khác"]').click();
      const menuItem = page.locator(
        '[data-testid="rowmenu-backdrop"] + div button',
        { hasText: 'Xem và duyệt' },
      );
      const menuItemVisible = await waitFor(
        () => menuItem.first().isVisible().catch(() => false),
        5000,
      );
      log('GĐKV: menu ⋮ có mục "Xem và duyệt"', !!menuItemVisible);
      await menuItem.first().click();

      const approvalBlock = page.locator('[data-entry-approval]');
      const blockVisible = await waitFor(
        () => approvalBlock.first().isVisible().catch(() => false),
        20000,
      );
      log('Modal mở, khối duyệt xuất hiện', !!blockVisible);

      if (blockVisible) {
        const popupDetail = await page
          .locator('.modal-overlay')
          .filter({ hasText: 'TEST_APV_0001' })
          .count();
        log('Popup hiển thị chi tiết đúng mã đề xuất', popupDetail > 0, `overlays=${popupDetail}`);

        const approveBtn = approvalBlock.first().locator('button', {
          hasText: 'Xác nhận duyệt',
        });
        const rejectBtn = approvalBlock.first().locator('button.btn-error', {
          hasText: 'Từ chối',
        });
        log(
          'Khối duyệt có nút "Xác nhận duyệt" và "Từ chối"',
          (await approveBtn.count()) === 1 && (await rejectBtn.count()) === 1,
          `approve=${await approveBtn.count()} reject=${await rejectBtn.count()}`,
        );

        await approveBtn.click();
        const dialog = page.locator('.confirm-dialog');
        const dialogVisible = await waitFor(
          () => dialog.isVisible().catch(() => false),
          5000,
        );
        log('ConfirmDialog hiện khi bấm duyệt', !!dialogVisible);
        if (dialogVisible) {
          const title = await dialog.locator('.confirm-title').innerText();
          log('Tiêu đề ConfirmDialog đúng', title.includes('Xác nhận duyệt đề xuất'), title);
          await dialog.locator('button', { hasText: 'Xác nhận duyệt' }).click();
          const toast = page.getByText('Đã duyệt đề xuất').first();
          const toastVisible = await waitFor(
            () => toast.isVisible().catch(() => false),
            15000,
          );
          log('Toast "Đã duyệt đề xuất..." hiển thị', !!toastVisible);
        }
        const blockGone = await waitFor(
          async () => (await page.locator('[data-entry-approval]').count()) === 0,
          10000,
        );
        log('Modal tự đóng sau khi duyệt', !!blockGone);
        const rowUpdated = await waitFor(
          async () => {
            if (!(await rowApv.isVisible().catch(() => false))) return false;
            const text = await rowApv.innerText();
            return (
              !text.includes('Xem và duyệt') &&
              text.includes('Đang đánh giá quy hoạch và pháp lý')
            );
          },
          20000,
        );
        log(
          'Hàng 1383 chuyển "Đang đánh giá quy hoạch và pháp lý", nút biến mất',
          !!rowUpdated,
          rowUpdated
            ? ''
            : (await rowApv.innerText().catch(() => ''))
                .replace(/\s+/g, ' ')
                .slice(0, 160),
        );
      }

      // --- Từ chối qua nút inline ---
      await inlineRej.click();
      const rejBlock = page.locator('[data-entry-approval]');
      const rejVisible = await waitFor(
        () => rejBlock.first().isVisible().catch(() => false),
        20000,
      );
      log('Modal từ chối mở (TEST_REJ_0001)', !!rejVisible);
      if (rejVisible) {
        await rejBlock
          .first()
          .locator('button.btn-error', { hasText: 'Từ chối' })
          .click();
        const textarea = page.locator('#entry-reject-reason');
        const taVisible = await waitFor(
          () => textarea.isVisible().catch(() => false),
          5000,
        );
        log('Ô nhập lý do từ chối hiển thị', !!taVisible);
        if (taVisible) {
          const submit = page.locator('button', { hasText: 'Xác nhận từ chối' });
          const disabled0 = await submit.first().isDisabled();
          log('Nút gửi bị khóa khi chưa nhập lý do', disabled0 === true);
          await textarea.fill('Thiếu bản vẽ vị trí dự kiến (test E2E)');
          const enabled = !(await submit.first().isDisabled());
          log('Nút gửi mở sau khi nhập lý do', enabled);
          await submit.first().click();
          const toast2 = page.getByText('Đã từ chối đề xuất').first();
          const toast2v = await waitFor(
            () => toast2.isVisible().catch(() => false),
            15000,
          );
          log('Toast "Đã từ chối đề xuất..." hiển thị', !!toast2v);
        }
        const rejBlockGone = await waitFor(
          async () => (await page.locator('[data-entry-approval]').count()) === 0,
          10000,
        );
        log('Modal tự đóng sau khi từ chối', !!rejBlockGone);
        // prioritize_workflow đẩy REJECTED xuống cuối danh sách (pageSize=20),
        // nên dùng ô tìm kiếm để xác minh trạng thái cuối của hàng
        await page
          .locator('input[placeholder*="Tìm theo tên"]')
          .first()
          .fill('TEST_REJ_0001');
        const rejRowUpdated = await waitFor(
          async () => {
            if (!(await rowRej.isVisible().catch(() => false))) return false;
            const text = await rowRej.innerText();
            return !text.includes('Xem và duyệt') && text.includes('Từ chối');
          },
          15000,
        );
        log(
          'Hàng 1384 (qua ô tìm kiếm) chuyển "Từ chối", nút biến mất',
          !!rejRowUpdated,
          rejRowUpdated
            ? ''
            : (await rowRej.innerText().catch(() => 'không thấy hàng'))
                .replace(/\s+/g, ' ')
                .slice(0, 160),
        );
      }
    }
    await context.close();
  } catch (e) {
    log('GĐKV: phần kiểm tra lỗi', false, String(e).slice(0, 300));
  }

  await browser.close();

  const failed = results.filter((r) => !r.ok);
  const summary = `\nTOTAL ${results.length} | PASS ${results.length - failed.length} | FAIL ${failed.length}`;
  console.log(summary);
  console.log(`CONSOLE ERRORS (${consoleErrors.length}):`);
  consoleErrors.forEach((e) => console.log(`  - ${e}`));

  const report = [
    ...results.map((r) => `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.extra ? ` | ${r.extra}` : ''}`),
    summary,
    `CONSOLE ERRORS (${consoleErrors.length}):`,
    ...consoleErrors.map((e) => `  - ${e}`),
  ].join('\n');
  fs.writeFileSync(path.join(__dirname, 'test-entry-approval-results.txt'), report, 'utf8');

  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
