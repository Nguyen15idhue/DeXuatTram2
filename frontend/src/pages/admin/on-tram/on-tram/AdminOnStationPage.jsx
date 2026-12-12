import PageHeader from "../../../../components/ui/PageHeader";
import OnStationSheetSyncButton from "../../../../components/admin/OnStationSheetSyncButton";
import ChargingStationWorklist from "../../../../components/admin/ChargingStationWorklist";
import { getStageConfig } from "../../../../utils/chargingStation";

const STAGE = "on-tram";

const AdminOnStationPage = () => (
  <div>
    <PageHeader
      title={getStageConfig(STAGE).title}
      subtitle="Quản lý ON trạm từ đề xuất đã ký"
      actions={<OnStationSheetSyncButton />}
    />
    <ChargingStationWorklist stage={STAGE} />
  </div>
);

export default AdminOnStationPage;
