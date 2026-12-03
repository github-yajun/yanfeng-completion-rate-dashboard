import { axiosForBackend } from '@lark-apaas/client-toolkit/utils/getAxiosForBackend';

export interface WorkOrderRow {
  no: string;
  part: string;
  desc: string;
  plan: number;
  done: number;
  status: string;
}

export interface Station {
  station: string;
  line: string;
  craft: 'auto' | 'weld';
  desc: string;
  plan: number;
  done: number;
  rate: number;
  status: 'ok' | 'warn' | 'danger';
  orders: WorkOrderRow[];
  orderTotal: number;
}

export interface DashboardData {
  dateText: string;
  shift: string;
  fetchTime: string;
  base: number;
  overall: { plan: number; done: number; rate: number; status: string };
  auto: { plan: number; done: number; rate: number };
  weld: { plan: number; done: number; rate: number };
  autoStations: Station[];
  weldStations: Station[];
}

/** 拉取看板实时数据（后端每 60 秒从 MES 抓取并汇总） */
export async function fetchDashboard(): Promise<DashboardData> {
  const response = await axiosForBackend({
    url: '/api/dashboard/completion',
    method: 'GET',
  });
  return response.data as DashboardData;
}
