/**
 * 平台注入的运行时信息。
 * 注意：妙搭注入的是小写 `window.__platform__`，历史上也用过 `__PLATFORM__`，两个都兼容。
 */
export interface PlatformConfig {
  userId?: string;
  loginUrl?: string;
  appId?: string;
  appName?: string;
  csrfToken?: string;
  environment?: string;
}

export function platformConfig(): PlatformConfig {
  const w: any = window as any;
  return (w.__platform__ ?? w.__PLATFORM__ ?? {}) as PlatformConfig;
}

/** 当前登录用户 ID（未登录返回空串） */
export function pageUserId(): string {
  const w: any = window as any;
  const id = platformConfig().userId ?? w?.userId ?? '';
  return id ? String(id) : '';
}

/** 平台登录地址；已带 redirect_uri 回跳到当前页，相对路径直接可用 */
export function platformLoginUrl(): string {
  const url = platformConfig().loginUrl ?? '';
  if (url) return url;
  // 兜底：拼一个回跳当前页的登录地址（部分环境只给 runtime 前缀）
  return `/runtime/page/login?redirect_uri=${encodeURIComponent(location.href)}`;
}
