import PageHeader from "../../../../components/ui/PageHeader";
import ChargingStationInfrastructureTabs from "./components/ChargingStationInfrastructureTabs";
import { getStageConfig } from "../../../../utils/chargingStation";

const STAGE = "xay-dung-ha-tang";

const AdminInfrastructurePage = () => (
  <div>
    <PageHeader
      title={getStageConfig(STAGE).title}
      subtitle="Quản lý ON trạm từ đề xuất đã ký"
    />
    <ChargingStationInfrastructureTabs />
  </div>
);

export default AdminInfrastructurePage;
