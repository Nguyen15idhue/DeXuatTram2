import PageHeader from "../../../../components/ui/PageHeader";
import ChargingStationTab from "./components/ChargingStationTab";
import OnStationSheetSyncButton from "../../../../components/admin/OnStationSheetSyncButton";
import { getStageConfig } from "../../../../utils/chargingStation";

const AdminChargingStationsPage = () => {
  const config = getStageConfig("thong-tin-chung");
  return (
    <div>
      <PageHeader
        title={config.title}
        subtitle="Quản lý ON trạm từ đề xuất đã ký"
        actions={<OnStationSheetSyncButton />}
      />
      <ChargingStationTab stage={config.key} />
    </div>
  );
};

export default AdminChargingStationsPage;
