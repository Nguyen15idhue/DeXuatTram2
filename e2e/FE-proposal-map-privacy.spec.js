const { test, expect } = require('@playwright/test');

const baseURL = new URL(process.env.E2E_BASE_URL || 'http://127.0.0.1:5174').origin;
test.use({ baseURL });

for (const renderer of ['leaflet', 'maplibre']) {
test(`${renderer}: map shows and updates elapsed time for detailed proposal and ON progress`, async ({ page }) => {
  test.setTimeout(120000);
  await page.clock.install({ time: new Date('2026-12-06T12:00:00+07:00') });
  const proposal = { id: 501, user_id: 1, latitude: 21.03, longitude: 105.85,
    status: 'APPROVED', ma_de_xuat: 'DX-TEST', approved_at: '2026-11-12T10:00:00+07:00',
    map_pole_summary: '' };
  await page.addInitScript(() => localStorage.setItem('token', 'map-workflow-test'));
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data = [];
    if (path === '/api/auth/me') data = { user: { id: 1, role: 'CTV', full_name: 'Tester' } };
    if (path === '/api/proposals') data = [proposal];
    if (path === '/api/map-configs') data = { renderer, tile_provider_id: 'leaflet-osm',
      default_mode: 'satellite', tile_mode: 'direct', center_lat: 21.03, center_lng: 105.85,
      default_zoom: 16, show_boundaries: 0, show_province_labels: 0, show_cluster: 0 };
    await route.fulfill({ json: { success: true, data } });
  });
  await page.route(/^https?:\/\//, route => new URL(route.request().url()).origin === baseURL ? route.fallback() : route.abort());
  for (const [status, onStatus, contractStatus, expected] of [
    ['APPROVED', null, null, 'Đã duyệt BCĐX'],
    ['GRADING', null, null, 'Đang đánh giá quy hoạch và pháp lý'],
    ['RE_GDTTKD_EVALUATING', null, null, 'GĐTTKD xem xét lại'],
    ['DEPLOYING', 'ONBOARDING', 'DOING', 'Đang ký hợp đồng'],
    ['DEPLOYING', 'ONBOARDING', 'DONE', 'Đang xây dựng hạ tầng'],
    ['DEPLOYING', 'INSTALLING', 'DONE', 'Đang lắp đặt']
  ]) {
    Object.assign(proposal, { status, on_workflow_status: onStatus, on_contract_status: contractStatus,
      map_status_started_at: status === 'RE_GDTTKD_EVALUATING' ? null : status === 'APPROVED' ? '2026-12-05T12:01:00+07:00' : '2026-12-04T12:00:00+07:00',
      map_status_started_estimated: status === 'GRADING' });
    await page.goto('/map');
    await page.waitForFunction(expected => window.__mapRuntime?.id === expected, renderer, { timeout: 45000 });
    await page.evaluate(() => {
      const runtime = window.__mapRuntime;
      if (runtime.id === 'leaflet') runtime.map.setView([21.03, 105.85], 16, { animate: false });
      else runtime.setView([21.03, 105.85], 16);
    });
    const map = page.locator(renderer === 'leaflet' ? '.leaflet-container' : '.maplibregl-canvas').first();
    const popup = page.locator('.leaflet-popup-content, .maplibregl-popup-content').last();
    await expect(async () => {
      const box = await map.boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(popup).toContainText('DX-TEST', { timeout: 3000 });
    }).toPass({ timeout: 30000, intervals: [1000] });
    const timeLabel = status === 'RE_GDTTKD_EVALUATING' ? 'Không rõ thời gian'
      : `${status === 'GRADING' ? 'Ước tính: ' : ''}${status === 'APPROVED' ? '23 giờ' : '2 ngày'}`;
    await expect(popup).toContainText(`Trạng thái đề xuất: ${expected} (${timeLabel})`);
    if (status === 'APPROVED') {
      await page.clock.fastForward(60000);
      await expect(popup).toContainText(`Trạng thái đề xuất: ${expected} (1 ngày)`);
    }
    if (status === 'APPROVED') await expect(popup).toContainText(/Ngày duyệt BCĐX: 12\/11\/2026 \(\d+ (?:ngày|giờ)\)/);
    else await expect(popup).not.toContainText('Ngày duyệt BCĐX');
  }
});
}

for (const renderer of ['leaflet', 'maplibre']) {
  for (const { role, department, status } of [
    ...['SUPER_ADMIN', 'ADMIN', 'SALES', 'CTV', 'NPP', 'MKT'].map(role => ({ role, department: '' })),
    { role: 'SALES', department: 'Ban Tổng Giám đốc' },
    { role: 'MKT', department: 'Ban Tổng Giám đốc' }
  ].flatMap(profile => ['PENDING', 'ACTIVE'].map(status => ({ ...profile, status })))) {
    test(`${renderer}: ${role}${department ? ' executive office' : ''} sees permitted ${status} proposal fields on both maps`, async ({ page }) => {
      test.setTimeout(90000);
      const isAdmin = role === 'ADMIN' || role === 'SUPER_ADMIN';
      const canSeeGroups = isAdmin || !!department;
      const proposal = {
        id: 501, user_id: 1, latitude: 21.03, longitude: 105.85,
        status, ma_de_xuat: 'DX-TEST', address: 'Địa chỉ đề xuất riêng',
        mo_hinh_dau_tu: 'NQ_LK', loai_tru_nq: [{ loai_tru: 'DC 30', so_luong: 1 }],
        loai_tru_lk: [{ loai_tru: 'DC 60', so_luong: 2 }],
        ...(canSeeGroups
          ? { map_pole_groups: [{ label: 'Trụ NQ', value: '3× DC 120' }, { label: 'Trụ LK', value: '6× DC 60' }] }
          : { map_pole_summary: '1× DC 30 + 2× DC 60 (tổng 3 trụ)', nearby_pole_summary: '1× DC 30 + 2× DC 60 (tổng 3 trụ)' })
      };
      const station = {
        id: 502, latitude: 21.031, longitude: 105.851, status: 'ACTIVE',
        name: 'Trạm kiểm thử', address: 'Địa chỉ trạm', mo_hinh_tram: 'LK'
      };
      await page.addInitScript(() => localStorage.setItem('token', 'map-privacy-test'));
      await page.route('**/api/**', async route => {
        const path = new URL(route.request().url()).pathname;
        let data = [];
        if (path === '/api/auth/me') data = { user: { id: 1, role, department, full_name: 'Tester', custom_data: {} } };
        if (path === '/api/proposals') data = [proposal];
        if (path === '/api/stations') data = [station];
        if (path === '/api/map-configs') data = {
          renderer, tile_provider_id: 'leaflet-osm', default_mode: 'satellite',
          tile_mode: 'direct', center_lat: 21.03, center_lng: 105.85, default_zoom: 16,
          show_boundaries: 0, show_province_labels: 0, show_cluster: 0
        };
        await route.fulfill({ json: { success: true, data } });
      });
      await page.route(/^https?:\/\//, route => new URL(route.request().url()).origin === baseURL ? route.fallback() : route.abort());
      await page.goto('/map');
      await expect(page.locator(renderer === 'leaflet' ? '.leaflet-container' : '.maplibregl-canvas')).toBeVisible({ timeout: 45000 });
      await page.waitForFunction(expected => window.__mapRuntime?.id === expected, renderer, { timeout: 45000 });

      async function openAt(lat, lng, expectedTitle, mapSelector) {
        const close = page.locator('.leaflet-popup-close-button, .maplibregl-popup-close-button').last();
        if (await close.isVisible()) await close.evaluate(element => element.click());
        await page.evaluate(([lat, lng]) => {
          const runtime = window.__mapRuntime;
          if (runtime.id === 'leaflet') runtime.map.setView([lat, lng], 16, { animate: false });
          else runtime.setView([lat, lng], 16);
        }, [lat, lng]);
        const map = page.locator(mapSelector).last();
        const popup = page.locator('.leaflet-popup-content, .maplibregl-popup-content').last();
        await expect(async () => {
          const box = await map.boundingBox();
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await expect(popup).toContainText(expectedTitle, { timeout: 3000 });
        }).toPass({ timeout: 30000, intervals: [1000] });
        return popup;
      }

      async function checkProposal(popup) {
        if (canSeeGroups) {
          await expect(popup).toContainText('Trụ NQ: 3× DC 120');
          await expect(popup).toContainText('Trụ LK: 6× DC 60');
          await expect(popup).not.toContainText('DC 30');
        } else {
          await expect(popup).toContainText('1× DC 30 + 2× DC 60 (tổng 3 trụ)');
          await expect(popup).not.toContainText('Trụ NQ:');
          await expect(popup).not.toContainText('Trụ LK:');
        }
        if (isAdmin) {
          await expect(popup).toContainText('Địa chỉ: Địa chỉ đề xuất riêng');
          await expect(popup).toContainText('Mô hình: Nhượng quyền + Liên kết');
        } else {
          await expect(popup).not.toContainText('Địa chỉ:');
          await expect(popup).not.toContainText('Mô hình:');
        }
      }

      const surface = renderer === 'leaflet' ? '.leaflet-container' : '.maplibregl-canvas';
      await checkProposal(await openAt(proposal.latitude, proposal.longitude, 'DX-TEST', surface));
      const stationPopup = await openAt(station.latitude, station.longitude, 'Trạm kiểm thử', surface);
      await expect(stationPopup).toContainText('Địa chỉ: Địa chỉ trạm');
      await expect(stationPopup).toContainText('Mô hình: Liên kết');

      await page.evaluate(async () => {
        const { default: React } = await import('/node_modules/.vite/deps/react.js');
        const { default: ReactDOM } = await import('/node_modules/.vite/deps/react-dom_client.js');
        const { AuthProvider } = await import('/src/features/identity/AuthContext.jsx');
        const { default: LocationMapModal } = await import('/src/components/LocationMapModal.jsx');
        const root = document.createElement('div');
        document.body.appendChild(root);
        ReactDOM.createRoot(root).render(React.createElement(AuthProvider, null,
          React.createElement(LocationMapModal, { open: true, lat: 21.03, lng: 105.85, onClose: () => {} })));
      });
      const modal = page.locator('.location-map-modal');
      await expect(modal).toBeVisible();
      await expect(modal.locator(surface)).toBeVisible({ timeout: 45000 });
      await checkProposal(await openAt(proposal.latitude, proposal.longitude, 'DX-TEST', `.location-map-modal ${surface}`));
      const nearbyStation = await openAt(station.latitude, station.longitude, 'Trạm kiểm thử', `.location-map-modal ${surface}`);
      await expect(nearbyStation).toContainText('Địa chỉ: Địa chỉ trạm');
      await expect(nearbyStation).toContainText('Mô hình: Liên kết');
    });
  }
}
