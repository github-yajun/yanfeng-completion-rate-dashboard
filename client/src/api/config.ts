import { axiosForBackend } from '@lark-apaas/client-toolkit/utils/getAxiosForBackend';

/**
 * 平台在页面里注入了当前登录用户（window.userId / __PLATFORM__.userId）。
 * 线上网关不一定把身份头透传到 /api，这里显式带上，服务端作为兜底来源。
 */
function pageUserId(): string {
  const w: any = window as any;
  const id = w?.userId ?? w?.__PLATFORM__?.userId ?? '';
  return id ? String(id) : '';
}

function withUser(config: any) {
  const uid = pageUserId();
  if (!uid) return config;
  return { ...config, headers: { ...(config.headers ?? {}), 'x-app-user-id': uid } };
}

import type { ConfigResponse, DashboardConfig } from '../../../shared/dashboard-config';
import type { ConfigMe } from '../../../shared/config-permission';

/** 读取整份看板配置（车间 / 工序 / 工位 / 负责人 / 休息制度） */
export async function fetchConfig(): Promise<ConfigResponse & { me: ConfigMe }> {
  const res = await axiosForBackend(withUser({ url: '/api/config', method: 'GET' }));
  return res.data as ConfigResponse & { me: ConfigMe };
}

/** 当前登录人在配置页上的能力（未登录或接口异常时返回 null） */
export async function fetchMe(): Promise<ConfigMe | null> {
  try {
    const res = await axiosForBackend(withUser({ url: '/api/config/me', method: 'GET' }));
    return res.data as ConfigMe;
  } catch {
    return null;
  }
}

/** 整份保存配置（批量粘贴 / 批量删除在前端改完数组后一起提交） */
export async function saveConfig(config: DashboardConfig): Promise<ConfigResponse> {
  const res = await axiosForBackend(withUser({ url: '/api/config', method: 'PUT', data: config }));
  return res.data as ConfigResponse;
}

/** 产线代码 → 产线名称（来自 MES，服务端缓存 10 分钟） */
export async function fetchLineNames(): Promise<Record<string, string>> {
  const res = await axiosForBackend({ url: '/api/dashboard/line-names', method: 'GET' });
  const data = res.data as { names?: Record<string, string> };
  return data.names ?? {};
}

/** 按邮箱 / 姓名查人（仅管理员可用），返回可直接加入白名单的 userId */
export async function lookupMembers(query: string): Promise<
  { userId: string; name: string; email: string; department: string }[]
> {
  const res = await axiosForBackend(
    withUser({
      url: '/api/config/lookup',
      method: 'GET',
      params: { q: query },
    }),
  );
  return (res.data as any)?.list ?? [];
}
