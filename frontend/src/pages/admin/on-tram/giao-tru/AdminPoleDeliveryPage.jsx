import PageHeader from "../../../../components/ui/PageHeader";
import ChargingStationWorklist from "../../../../components/admin/ChargingStationWorklist";
import { getStageConfig } from "../../../../utils/chargingStation";

const STAGE = "giao-tru";

const AdminPoleDeliveryPage = () => (
  <div>
    <PageHeader
      title={getStageConfig(STAGE).title}
      subtitle="Quản lý ON trạm từ đề xuất đã ký"
    />
    <ChargingStationWorklist stage={STAGE} />
  </div>
);

export default AdminPoleDeliveryPage;
