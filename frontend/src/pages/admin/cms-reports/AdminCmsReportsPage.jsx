import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, LoaderCircle, Play, RefreshCw } from 'lucide-react';
import { useAuth } from '../../../features/identity/AuthContext';
import { cmsReportService, cmsVehicleService, cmsCustomerService, cmsStationService, cmsAreaService } from '../../../services/api';
import PageHeader from '../../../components/ui/PageHeader';

const STATUS_LABELS = { RUNNING: 'Đang chạy', SUCCESS: 'Thành công', PARTIAL: 'Một phần bị lỗi', FAILED: 'Thất bại' };
const TARGET_LABELS = { summary: 'Tổng hợp', raw: 'Raw' };
const formatTime = value => value ? new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : '—';

const AdminCmsReportsPage = () => {
  const { token } = useAuth();
  const [data, setData] = useState(null);
  const [mode, setMode] = useState('day');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [vehicleSyncing, setVehicleSyncing] = useState(false);
  const [vehicleResult, setVehicleResult] = useState(null);
  const [vehicleError, setVehicleError] = useState('');
  const [vehicleFrom, setVehicleFrom] = useState('');
  const [vehicleTo, setVehicleTo] = useState('');
  const [customerStarting, setCustomerStarting] = useState(false);
  const [customerError, setCustomerError] = useState('');
  const [stationStarting, setStationStarting] = useState(false);
  const [stationError, setStationError] = useState('');
  const [areaStarting, setAreaStarting] = useState(false);
  const [areaError, setAreaError] = useState('');
  const mounted = useRef(false);
  const initialized = useRef(false);
  const load = useCallback(async () => {
    try {
      const response = await cmsReportService.getStatus(token);
      if (!response?.success || !response.data) throw new Error(response?.message || 'Không tải được trạng thái CMS');
      if (!mounted.current) return;
      setData(response.data);
      setError('');
      if (!initialized.current) {
        initialized.current = true;
        setFrom(response.data.yesterday);
        setTo(response.data.yesterday);
        setVehicleFrom(response.data.yesterday);
        setVehicleTo(response.data.yesterday);
      }
    } catch (cause) {
      if (mounted.current) setError(cause.message || 'Không tải được trạng thái CMS');
    }
  }, [token]);
  useEffect(() => {
    mounted.current = true;
    load();
    const timer = setInterval(load, 5000);
    return () => { mounted.current = false; clearInterval(timer); };
  }, [load]);
  const run = data?.run;
  const busy = starting || run?.status === 'RUNNING' || data?.faultSnapshot?.finalRun?.status === 'RUNNING';
  const endDate = mode === 'day' ? from : to;
  const maxDate = data?.raw?.enabled ? data.today || data.yesterday : data?.yesterday;
  const includesToday = Boolean(data?.yesterday && endDate > data.yesterday);
  const start = async event => {
    event.preventDefault();
    const rawOnly = event.nativeEvent.submitter?.value === 'raw';
    if (busy || !data?.configured || (rawOnly && !data.raw?.enabled)) return;
    if (!from || (mode === 'range' && (!to || from > to)) || (maxDate && endDate > maxDate)) {
      setError('Vui lòng chọn ngày hoặc khoảng ngày hợp lệ');
      return;
    }
    if (!rawOnly && includesToday) {
      setError('Báo cáo tổng hợp chỉ lấy đến ngày hôm qua. Dùng nút chỉ lấy dữ liệu raw để xuất ngày hôm nay.');
      return;
    }
    setStarting(true);
    setError('');
    try {
      const response = await cmsReportService.run(from, endDate, token, { rawOnly });
      if (!response?.success) throw new Error(response?.message || 'Không bắt đầu được thống kê CMS');
      await load();
    } catch (cause) {
      if (mounted.current) setError(cause.message || 'Không bắt đầu được thống kê CMS');
    } finally {
      if (mounted.current) setStarting(false);
    }
  };

  const runVehicleSync = async (all = false) => {
    if (!all && (!vehicleFrom || !vehicleTo || vehicleFrom > vehicleTo)) {
      setVehicleError('Vui lòng chọn khoảng ngày xe hợp lệ');
      return;
    }
    setVehicleSyncing(true);
    setVehicleError('');
    setVehicleResult(null);
    try {
      const response = await cmsVehicleService.run(vehicleFrom, vehicleTo, token, { all });
      if (!response?.success) throw new Error(response?.message || 'Không đồng bộ được danh sách xe');
      setVehicleResult(response.data);
    } catch (cause) {
      setVehicleError(cause.message || 'Không đồng bộ được danh sách xe');
    } finally {
      setVehicleSyncing(false);
    }
  };
  const startCustomerSync = async () => {
    setCustomerStarting(true);
    setCustomerError('');
    try {
      const response = await cmsCustomerService.run(token);
      if (!response?.success) throw new Error(response?.message || 'Không bắt đầu được đồng bộ khách hàng');
      await load();
    } catch (cause) {
      if (mounted.current) setCustomerError(cause.message || 'Không bắt đầu được đồng bộ khách hàng');
    } finally {
      if (mounted.current) setCustomerStarting(false);
    }
  };
  const startStationSync = async () => {
    setStationStarting(true);
    setStationError('');
    try {
      const response = await cmsStationService.run(token);
      if (!response?.success) throw new Error(response?.message || 'Không bắt đầu được đồng bộ trạm sạc');
      await load();
    } catch (cause) {
      if (mounted.current) setStationError(cause.message || 'Không bắt đầu được đồng bộ trạm sạc');
    } finally {
      if (mounted.current) setStationStarting(false);
    }
  };
  const startAreaSync = async () => {
    setAreaStarting(true);
    setAreaError('');
    try {
      const response = await cmsAreaService.run(token);
      if (!response?.success) throw new Error(response?.message || 'Không bắt đầu được đồng bộ địa điểm/khu vực');
      await load();
    } catch (cause) {
      if (mounted.current) setAreaError(cause.message || 'Không bắt đầu được đồng bộ địa điểm/khu vực');
    } finally {
      if (mounted.current) setAreaStarting(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Thống kê phiên sạc CMS" subtitle="Lấy trực tiếp từ CMS và xuất Google Sheet — không lưu database" />
      {error && <div role="alert" className="alert alert-error">{error}</div>}
      {data && !data.configured && <div role="alert" className="alert alert-warning">{data.message}</div>}
      <div className="card bg-base-100 shadow-sm border border-base-200">
        <div className="card-body gap-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">Tự động: {data?.schedule || 'Mỗi giờ (Asia/Ho_Chi_Minh) — tổng hợp hôm nay, chốt hôm qua; raw từ hôm qua đến hiện tại'}</p>
            <div className="flex gap-2">
              <button type="button" className="btn btn-sm btn-ghost" onClick={load}><RefreshCw size={16} /> Làm mới</button>
              {data?.spreadsheetUrl && <a className="btn btn-sm btn-outline" href={data.spreadsheetUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={16} /> Mở Google Sheet
              </a>}
            </div>
          </div>
          <form onSubmit={start} className="flex flex-wrap items-end gap-3">
            <label className="form-control">
              <span className="label-text mb-1">Chế độ lấy dữ liệu</span>
              <select aria-label="Chế độ lấy dữ liệu" className="select select-bordered" value={mode} onChange={event => setMode(event.target.value)} disabled={busy}>
                <option value="day">Một ngày</option><option value="range">Khoảng ngày</option>
              </select>
            </label>
            <label className="form-control">
              <span className="label-text mb-1">{mode === 'day' ? 'Ngày báo cáo' : 'Từ ngày'}</span>
              <input aria-label={mode === 'day' ? 'Ngày báo cáo' : 'Từ ngày'} type="date" className="input input-bordered" required
                max={maxDate} value={from} disabled={busy} onChange={event => setFrom(event.target.value)} />
            </label>
            {mode === 'range' && <label className="form-control">
              <span className="label-text mb-1">Đến ngày</span>
              <input aria-label="Đến ngày" type="date" className="input input-bordered" required
                min={from} max={maxDate} value={to} disabled={busy} onChange={event => setTo(event.target.value)} />
            </label>}
            <button type="submit" className="btn btn-primary" disabled={busy || !data?.configured}>
              {busy ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
              Lấy dữ liệu và xuất Google Sheet
            </button>
            <button type="submit" value="raw" className="btn btn-outline btn-primary"
              disabled={busy || !data?.configured || !data?.raw?.enabled}>
              {busy && run?.rawOnly ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
              Chỉ lấy raw data phiên sạc và xuất Google sheet
            </button>
          </form>
          <div className="text-sm text-base-content/70 space-y-1">
            <p>Trụ mới: ngày tạo cách ngày báo cáo không quá 1 tháng lịch. Thống kê chỉ tính phiên FINISHED có chi phí lớn hơn 0; thời lượng và doanh thu tính theo ngày bắt đầu.</p>
            <p>Phiên FINISHED thiếu thời gian kết thúc bị loại khỏi tất cả chỉ số phiên sạc; số phiên bị loại được ghi tại cột Cảnh báo dữ liệu.</p>
            <p>Online/offline là trạng thái lúc lấy dữ liệu, không phải lịch sử. Ngày đã có trên Sheet sẽ được cập nhật, không thêm dòng trùng.</p>
            <p>Cột AA — Số trụ lỗi do khách quan: trụ FAULT có lý do “Trạm sạc mất điện do điện lực”, “Mất mạng internet do nhà cung cấp” hoặc bắt đầu bằng “Lỗi khách quan”, không tính trụ 3kW. Chỉ cập nhật hôm nay; có thêm lượt lấy từ 23:55 giờ Việt Nam và giữ nguyên AA của ngày cũ.</p>
            <p>Thời điểm và cảnh báo dưới đây chỉ thuộc backend này, mất khi khởi động lại; hai backend cùng ghi Sheet có thể ghi đè nhau.</p>
            {data?.faultSnapshot?.latest && <p>Lần ghi trụ lỗi gần nhất của backend này: {data.faultSnapshot.latest.date} · {formatTime(data.faultSnapshot.latest.fetchedAt)} · {data.faultSnapshot.latest.count} trụ.</p>}
            {data?.faultSnapshot?.finalRun?.status === 'FAILED' && <p role="alert" className="text-error">Lượt lấy cuối ngày thất bại: {data.faultSnapshot.finalRun.error}</p>}
            {data?.faultSnapshot?.warning && <p role="alert" className="text-warning">{data.faultSnapshot.warning.message}</p>}
            {data?.raw && <p>
              Tab <strong>{data.raw.tabName}</strong>: {data.raw.enabled
                ? 'đồng bộ từng phiên không phải phiên test theo mã phiên; chạy lại sẽ cập nhật dòng cũ.'
                : 'chưa bật đồng bộ raw.'}
            </p>}
            {data?.raw?.enabled && <p>
              Khi chạy thủ công chỉ nút raw lấy được ngày hôm nay. Raw có mã khách hàng và biển số; không xuất tên chủ xe, số điện thoại hoặc số hóa đơn.
            </p>}
            <p>Tiến độ và kết quả dưới đây chỉ giữ trong bộ nhớ của một backend. Khởi động lại sẽ mất tiến độ; có thể chạy lại ngày cần lấy.</p>
          </div>
        </div>
      </div>
      <div className="card bg-base-100 shadow-sm border border-base-200">
        <div className="card-body gap-3">
          <h2 className="card-title text-base">Đồng bộ danh sách xe (tab thong_tin_xe)</h2>
          <p className="text-sm text-base-content/70">Đồng bộ theo mã xe: thêm xe mới, cập nhật xe đã có và giữ ô cũ khi CMS không có dữ liệu. Tự động chạy 06:00 mỗi ngày (chỉ xe tạo hôm qua).</p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="form-control">
              <span className="label-text mb-1">Từ ngày</span>
              <input aria-label="Xe từ ngày" type="date" className="input input-bordered" value={vehicleFrom} disabled={vehicleSyncing} onChange={event => setVehicleFrom(event.target.value)} />
            </label>
            <label className="form-control">
              <span className="label-text mb-1">Đến ngày</span>
              <input aria-label="Xe đến ngày" type="date" className="input input-bordered" value={vehicleTo} disabled={vehicleSyncing} onChange={event => setVehicleTo(event.target.value)} />
            </label>
            <button type="button" className="btn btn-primary" disabled={vehicleSyncing || !data?.configured}
              onClick={() => runVehicleSync(false)}>
              {vehicleSyncing ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
              Đồng bộ danh sách xe
            </button>
            <button type="button" className="btn btn-outline btn-primary" disabled={vehicleSyncing || !data?.configured}
              onClick={() => runVehicleSync(true)}>
              {vehicleSyncing ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
              Lấy tất cả xe
            </button>
          </div>
          {vehicleError && <div role="alert" className="alert alert-error">{vehicleError}</div>}
          {vehicleResult && <div className="text-sm text-base-content/70">
            Tổng {vehicleResult.total} xe · lọc {vehicleResult.filtered} · thêm mới {vehicleResult.added} · cập nhật {vehicleResult.updated} · không đổi {vehicleResult.skipped}
          </div>}
        </div>
      </div>
      <div className="card bg-base-100 shadow-sm border border-base-200">
        <div className="card-body gap-3">
          <h2 className="card-title text-base">Đồng bộ danh sách khách hàng (tab Danh_sach_khach_hang)</h2>
          <p className="text-sm text-base-content/70">
            Đồng bộ toàn bộ mỗi giờ, độc lập với raw; giữ ô cũ khi CMS trả rỗng và giữ khách không còn trong kết quả.
            Tab chứa tên, số điện thoại và email; hãy kiểm tra quyền chia sẻ của cả file Google Sheet.
          </p>
          {data?.customers && !data.customers.configured && <div role="alert" className="alert alert-warning">{data.customers.message}</div>}
          <div>
            <button type="button" className="btn btn-primary" onClick={startCustomerSync}
              disabled={!data?.customers?.configured || customerStarting || data.customers.run?.status === 'RUNNING'}>
              {customerStarting || data?.customers?.run?.status === 'RUNNING'
                ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
              Đồng bộ khách hàng ngay
            </button>
          </div>
          {customerError && <div role="alert" className="alert alert-error">{customerError}</div>}
          {data?.customers?.run && <div role="status" className="text-sm">
            <p>Lượt gần nhất: {STATUS_LABELS[data.customers.run.status] || data.customers.run.status}
              {' · '}Bắt đầu: {formatTime(data.customers.run.startedAt)}
              {' · '}Kết thúc: {formatTime(data.customers.run.finishedAt)}</p>
            {data.customers.run.result && <p>
              Tổng {data.customers.run.result.total} khách · thêm mới {data.customers.run.result.added}
              {' · '}cập nhật {data.customers.run.result.updated} · không đổi {data.customers.run.result.skipped}
            </p>}
            {data.customers.run.error && <p className="text-error">{data.customers.run.error}</p>}
          </div>}
        </div>
      </div>
      <div className="card bg-base-100 shadow-sm border border-base-200">
        <div className="card-body gap-3">
          <h2 className="card-title text-base">Đồng bộ danh sách trạm sạc (tab Danh_sach_tram_sac)</h2>
          <p className="text-sm text-base-content/70">
            Đồng bộ toàn bộ trạm theo mã trạm (loại trạm test, loại trụ sạc công suất 3kW trở xuống), thêm trạm mới,
            cập nhật trạm đã có và giữ ô cũ khi CMS trả rỗng. Tự động chạy 06:00 mỗi ngày.
          </p>
          {data?.stations && !data.stations.configured && <div role="alert" className="alert alert-warning">{data.stations.message}</div>}
          <div>
            <button type="button" className="btn btn-primary" onClick={startStationSync}
              disabled={!data?.stations?.configured || stationStarting || data?.stations?.run?.status === 'RUNNING'}>
              {stationStarting || data?.stations?.run?.status === 'RUNNING'
                ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
              Đồng bộ trạm sạc ngay
            </button>
          </div>
          {stationError && <div role="alert" className="alert alert-error">{stationError}</div>}
          {data?.stations?.run && <div role="status" className="text-sm">
            <p>Lượt gần nhất: {STATUS_LABELS[data.stations.run.status] || data.stations.run.status}
              {' · '}Bắt đầu: {formatTime(data.stations.run.startedAt)}
              {' · '}Kết thúc: {formatTime(data.stations.run.finishedAt)}</p>
            {data.stations.run.result && <p>
              Tổng {data.stations.run.result.total} trạm · thêm mới {data.stations.run.result.added}
              {' · '}cập nhật {data.stations.run.result.updated} · không đổi {data.stations.run.result.skipped}
            </p>}
            {data.stations.run.error && <p className="text-error">{data.stations.run.error}</p>}
          </div>}
        </div>
      </div>
      <div className="card bg-base-100 shadow-sm border border-base-200">
        <div className="card-body gap-3">
          <h2 className="card-title text-base">Đồng bộ địa điểm/khu vực (tab Danh_sach_dia_diem)</h2>
          <p className="text-sm text-base-content/70">
            Cây Tỉnh → Xã của CMS, phẳng 11 cột A–K (giữ root Việt Nam); tra Area_ID của trạm để lấy tên Tỉnh/TP.
            Tự động chạy 06:00 mỗi ngày.
          </p>
          {data?.areas && !data.areas.configured && <div role="alert" className="alert alert-warning">{data.areas.message}</div>}
          <div>
            <button type="button" className="btn btn-primary" onClick={startAreaSync}
              disabled={!data?.areas?.configured || areaStarting || data?.areas?.run?.status === 'RUNNING'}>
              {areaStarting || data?.areas?.run?.status === 'RUNNING'
                ? <LoaderCircle size={16} className="animate-spin" /> : <Play size={16} />}
              Đồng bộ địa điểm ngay
            </button>
          </div>
          {areaError && <div role="alert" className="alert alert-error">{areaError}</div>}
          {data?.areas?.run && <div role="status" className="text-sm">
            <p>Lượt gần nhất: {STATUS_LABELS[data.areas.run.status] || data.areas.run.status}
              {' · '}Bắt đầu: {formatTime(data.areas.run.startedAt)}
              {' · '}Kết thúc: {formatTime(data.areas.run.finishedAt)}</p>
            {data.areas.run.result && <p>
              Tổng {data.areas.run.result.total} khu vực · thêm mới {data.areas.run.result.added}
              {' · '}cập nhật {data.areas.run.result.updated} · không đổi {data.areas.run.result.skipped}
            </p>}
            {data.areas.run.error && <p className="text-error">{data.areas.run.error}</p>}
          </div>}
        </div>
      </div>
      {run && <section className="space-y-3" aria-label="Lượt thống kê">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold">Lượt gần nhất: {STATUS_LABELS[run.status] || run.status}</h2>
          <span>{run.processed}/{run.totalDays} ngày</span>
          <span className="text-sm">{run.from} → {run.to}</span>
          {run.rawOnly && <span className="badge badge-outline">Chỉ dữ liệu raw</span>}
        </div>
        <p role="status">{run.phase}</p>
        <p className="text-sm text-base-content/60">Bắt đầu: {formatTime(run.startedAt)} · Kết thúc: {formatTime(run.finishedAt)}</p>
        {run.status === 'RUNNING' && <progress className="progress progress-primary w-full" value={run.processed} max={run.totalDays} />}
        {run.errors?.length > 0 && <div role="alert" className="alert alert-error block">
          {run.errors.map((item, index) => <p key={`${item.date || 'run'}-${index}`}>
            {data?.raw?.enabled && item.target ? `[${TARGET_LABELS[item.target]}] ` : ''}
            {item.date ? `${item.date}: ` : ''}{item.message}
          </p>)}
          <p>{run.errors.some(item => item.date)
            ? data?.raw?.enabled
              ? 'Phần bị lỗi chưa được xác nhận đồng bộ. Chọn lại ngày/khoảng ngày để chạy lại.'
              : 'Ngày bị lỗi chưa được xác nhận đồng bộ. Chọn lại ngày/khoảng ngày để chạy lại.'
            : run.status === 'PARTIAL'
              ? 'Phần còn lại đã được ghi. Hãy xử lý lỗi trên trước khi chạy lại.'
              : 'Lượt này chưa ghi báo cáo. Hãy xử lý lỗi trên trước khi chạy lại.'}</p>
        </div>}
        {run.rawResults?.length > 0 && <div className="overflow-x-auto rounded-box border border-base-200">
          <table className="table table-sm">
            <caption className="text-left p-2">Đã đồng bộ {data.raw.tabName}</caption>
            <thead><tr><th>Ngày sạc</th><th>Số phiên đã đồng bộ</th></tr></thead>
            <tbody>{run.rawResults.map(({ date, count }) => <tr key={date}>
              <td>{date}</td><td>{count.toLocaleString('vi-VN')}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        {run.rows?.length > 0 && <div className="overflow-x-auto rounded-box border border-base-200">
          <table className="table table-sm">
            <caption className="text-left p-2">Các ngày đã ghi thành công lên Google Sheet</caption>
            <thead><tr>{data.headers.map(header => <th key={header} className="whitespace-nowrap">{header}</th>)}</tr></thead>
            <tbody>{run.rows.map(row => <tr key={row[0]}>{row.map((cell, index) => <td key={index} className="whitespace-nowrap">
              {[1, 22].includes(index) ? formatTime(cell) : cell == null ? '—' : typeof cell === 'number' ? cell.toLocaleString('vi-VN', { maximumFractionDigits: 4 }) : cell}
            </td>)}</tr>)}</tbody>
          </table>
        </div>}
      </section>}
    </div>
  );
};

export default AdminCmsReportsPage;
