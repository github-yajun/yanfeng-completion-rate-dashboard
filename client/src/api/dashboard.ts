import { axiosForBackend } from '@lark-apaas/client-toolkit/utils/getAxiosForBackend';

/** 看板标识：all = 全部工序（首页），assembly = 自动装配线 & 焊接，burncal = 烧录 & 标定，zpcj = 装配车间 */
export type BoardKey = 'all' | 'assembly' | 'burncal' | 'zpcj' | 'zscj';

export interface WorkOrderRow {
  no: string;
  part: string;
  desc: string;
  plan: number;
  done: number;
  /** 该工单可疑品数量 */
  suspect: number;
  status: string;
  /** 命中的项目；未命中为空串 */
  project: string;
  /** 命中的负责人；未命中为空串 */
  owner: string;
}

export interface Station {
  station: string;
  line: string;
  /** 工序 key，由配置下发（不再限定固定枚举） */
  craft: string;
  desc: string;
  plan: number;
  done: number;
  rate: number;
  /** 可疑品数量（MES suspiciousPartQty 之和） */
  suspect: number;
  /** 合格率 = 1 - 可疑品数 / 完成数；完成数为 0 时为 null */
  passRate: number | null;
  status: 'ok' | 'warn' | 'danger';
  orders: WorkOrderRow[];
  orderTotal: number;
  /** 卡片底部「项目：负责人」；空数组表示不渲染该行 */
  ownerTag: OwnerTagItem[];
  /** 延班生产中：该卡展示的是上一班数据 */
  handover?: boolean;
  /** 存在延班：上一班在本班开班后仍生产超过 1 小时（毫秒时长） */
  overrunMs?: number;
  /** 停机：来自「产线状态上报」表，按产线代码精确命中 */
  down?: boolean;
  /** 停机原因 */
  downReason?: string;
  /** 问题类型（与停机原因同行展示，位于其左侧） */
  downType?: string;
  /** 本次刷新才转为停机：显示「New! · 停机」，只在第一次刷新出现 */
  downNew?: boolean;
  /** 当班停线当班恢复：累计停机分钟（向上取整），显示在「存在延班」位置 */
  downRecoveredMin?: number;
  /** 停机明细：有「停机 N 分钟」标记时点击卡片展示 */
  downRecords?: Array<{ reason: string; startAt: string; endAt: string; impact: string; reporter: string }>;
  /** 停机起始时间（开始时间，缺失时用记录时间） */
  downSince?: string;
  /** 线别（显示在产线代码右侧，空串不渲染） */
  lineLevel: string;
  /** 当班班组长（显示在完成率下方靠右，空串不渲染） */
  leader: string;
}

/** 工位卡片上的「项目：负责人」条目 */
export interface OwnerTagItem {
  project: string;
  owner: string;
}

/** 工序分组：烧录 / 标定 / 自动装配线 / 焊接 —— 由后端按看板配置下发 */
export interface StationGroup {
  key: string;
  label: string;
  plan: number;
  done: number;
  rate: number;
  suspect: number;
  passRate: number | null;
  status: 'ok' | 'warn' | 'danger';
  stations: Station[];
}

/**
 * 车间级汇总：把若干工序分组合并成一个「车间」口径。
 * 计划/完成/可疑品分别求和后再算比率（按完成数加权），不是各工序完成率的算术平均。
 */
export interface Section {
  key: string;
  label: string;
  plan: number;
  done: number;
  rate: number;
  suspect: number;
  passRate: number | null;
  status: 'ok' | 'warn' | 'danger';
}

export interface DashboardData {
  /** 本轮 MES 无响应，返回的是上次成功数据 */
  stale?: boolean;
  /** 上次成功数据的取数时刻 */
  staleFrom?: string;
  /** 停机数据源状态（source=none 表示没接到数据，不是真的没停机） */
  lineStatus?: { source: 'lark' | 'file' | 'none'; lines: number; at: number; error?: string };
  board: BoardKey;
  subtitle: string;
  dateText: string;
  shift: string;
  fetchTime: string;
  base: number;
  overall: {
    plan: number;
    done: number;
    rate: number;
    suspect: number;
    passRate: number | null;
    status: string;
  };
  groups: StationGroup[];
  /** 车间级汇总卡（仅首页下发，其余看板为空数组） */
  sections: Section[];
  /** 合格率阈值（按工序 key），由配置下发；缺省时前端回退到内置规则 */
  rules: Record<string, { red: number; green: number; greenStrict?: boolean }>;
}

/** 拉取看板实时数据（后端每 60 秒从 MES 抓取并汇总） */
export async function fetchDashboard(board: BoardKey): Promise<DashboardData> {
  const response = await axiosForBackend({
    url: '/api/dashboard/completion',
    method: 'GET',
    params: { board },
  });
  return response.data as DashboardData;
}
