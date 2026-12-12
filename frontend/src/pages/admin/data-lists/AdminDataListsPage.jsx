import { useParams } from 'react-router-dom';
import DataListManager from './components/DataListManager';
import DataListEditor from './components/DataListEditor';

const AdminDataListsPage = () => {
  const { id } = useParams();
  return id ? <DataListEditor /> : <DataListManager />;
};

export default AdminDataListsPage;
