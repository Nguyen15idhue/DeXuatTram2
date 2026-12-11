import PageHeader from "../../../../components/ui/PageHeader";
import ChargingStationContractTabs from "./components/ChargingStationContractTabs";
import { getStageConfig } from "../../../../utils/chargingStation";

const STAGE = "khoi-tao-hop-dong";

const AdminContractSetupPage = () => (
  <div>
    <PageHeader
      title={getStageConfig(STAGE).title}
      subtitle="Quản lý ON trạm từ đề xuất đã ký"
    />
    <ChargingStationContractTabs />
  </div>
);

export default AdminContractSetupPage;
