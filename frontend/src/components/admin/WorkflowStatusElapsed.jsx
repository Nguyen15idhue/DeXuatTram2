import { useEffect, useState } from 'react';
import { formatWorkflowElapsed } from '../../utils/workflowElapsed';

const listeners = new Set();
let timer;
const subscribe = listener => {
  listeners.add(listener);
  if (!timer) timer = setInterval(() => listeners.forEach(fn => fn(Date.now())), 60000);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      clearInterval(timer);
      timer = null;
    }
  };
};

const ElapsedTime = ({ value, estimated }) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => subscribe(setNow), []);
  const duration = formatWorkflowElapsed(value, now);
  return <div className="text-xs text-base-content/60">
    {duration ? `${estimated ? 'Ước tính: ' : ''}${duration}` : 'Không rõ thời gian'}
  </div>;
};

const WorkflowStatusElapsed = ({ value, estimated, status }) => {
  if (['ACTIVE', 'OPERATING', 'CANCELLED', 'ARCHIVED'].includes(status)) return null;
  return <ElapsedTime value={value} estimated={estimated} />;
};

export default WorkflowStatusElapsed;
