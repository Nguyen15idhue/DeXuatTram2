const DeviceReplacementForm = ({
  devices,
  selectedDeviceId,
  expiresIn,
  loading,
  onSelect,
  onSubmit,
  onCancel,
}) => (
  <form onSubmit={onSubmit}>
    <p className="mb-3">
      Tài khoản đã đăng nhập trên 3 thiết bị. Chọn một thiết bị để đăng xuất và tiếp tục trên thiết bị này.
    </p>
    <p className="mb-3 text-sm" role="status">
      Yêu cầu còn hiệu lực {expiresIn} giây.
    </p>
    <div className="space-y-2 mb-4">
      {devices.map((device) => (
        <label key={device.id} className="flex items-start gap-3 rounded-lg border p-3 cursor-pointer">
          <input
            type="radio"
            name="device-to-revoke"
            className="radio radio-primary mt-1"
            value={device.id}
            checked={selectedDeviceId === device.id}
            onChange={() => onSelect(device.id)}
          />
          <span>
            <span className="font-medium">{device.label}</span>
            {device.isActive && <span className="badge badge-success badge-sm ml-2">Đang hoạt động</span>}
            <span className="block text-xs opacity-70 mt-1">
              Hoạt động gần nhất: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString("vi-VN") : "Không rõ"}
            </span>
          </span>
        </label>
      ))}
    </div>
    <button type="submit" className="btn btn-primary w-full" disabled={loading || !selectedDeviceId}>
      {loading ? "Đang đăng xuất thiết bị..." : "Đăng xuất thiết bị đã chọn"}
    </button>
    <button type="button" className="btn btn-ghost w-full mt-2" disabled={loading} onClick={onCancel}>
      Hủy và bắt đầu lại
    </button>
  </form>
);

export default DeviceReplacementForm;
