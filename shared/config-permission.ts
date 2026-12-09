/** 配置页可维护的标签页 */
export type ConfigTab = 'section' | 'craft' | 'station' | 'rest' | 'owner' | 'leader';

export const CONFIG_TABS: ConfigTab[] = ['section', 'craft', 'station', 'rest', 'owner', 'leader'];

/** 级别：可阅读 / 可编辑 / 可管理 */
export type ConfigLevel = 'read' | 'edit' | 'manage';

export const LEVEL_LABELS: Record<ConfigLevel, string> = {
  read: '可阅读',
  edit: '可编辑',
  manage: '可管理',
};

/**
 * 一个授权成员 = 用户 + 级别 + 可访问的标签页。
 * 用应用自己的配置表维护，不依赖平台角色服务。
 */
export interface MemberPerm {
  /** 飞书 / 妙搭用户 ID（拦截页会显示，复制过来即可） */
  userId: string;
  /** 姓名或备注，仅用于辨识 */
  name: string;
  level: ConfigLevel;
  /** 可访问的标签页；不在列表里的标签页对该成员完全隐藏 */
  tabs: ConfigTab[];
}

/** 单个标签页的最终权限 */
export type Cap = 'none' | 'read' | 'write';

export interface ConfigCaps {
  tabs: Record<ConfigTab, Cap>;
  /** 能否进入权限管理（可管理级别） */
  canManage: boolean;
  /** 生效级别 */
  level: ConfigLevel | null;
}

export interface ConfigMe {
  userId: string | null;
  userName: string | null;
  level: ConfigLevel | null;
  caps: ConfigCaps;
  source: 'whitelist' | 'bootstrap' | 'anonymous' | 'preview';
  message?: string;
}

const emptyTabs = (): Record<ConfigTab, Cap> => ({
  section: 'none',
  craft: 'none',
  station: 'none',
  rest: 'none',
  owner: 'none',
  leader: 'none',
});

export const emptyCaps = (): ConfigCaps => ({ tabs: emptyTabs(), canManage: false, level: null });

/** 由白名单算出能力：级别决定读写，标签页决定可见性 */
export function capsForMember(member: MemberPerm | undefined | null): ConfigCaps {
  if (!member) return emptyCaps();
  const caps = emptyCaps();
  caps.level = member.level;
  caps.canManage = member.level === 'manage';
  const tabs = new Set(member.tabs ?? []);
  CONFIG_TABS.forEach((t) => {
    if (!tabs.has(t)) return;
    caps.tabs[t] = member.level === 'read' ? 'read' : 'write';
  });
  return caps;
}

/** 管理员满权限（首次认领时用） */
export const adminCaps = (): ConfigCaps => ({
  tabs: { section: 'write', craft: 'write', station: 'write', rest: 'write', owner: 'write', leader: 'write' },
  canManage: true,
  level: 'manage',
});

/** 是否有任意标签页可读（决定能不能进配置页） */
export const hasAnyRead = (caps: ConfigCaps) => CONFIG_TABS.some((t) => caps.tabs[t] !== 'none');

/** 是否有任意标签页可写（决定要不要显示保存按钮） */
export const hasAnyWrite = (caps: ConfigCaps) => CONFIG_TABS.some((t) => caps.tabs[t] === 'write');

/** 固定管理员：始终为「可管理」，且不可从名单中删除 */
export const PROTECTED_ADMIN_ID = '1798918340932666';
export const PROTECTED_ADMIN_NAME = '陈亚云';

/**
 * 名单归一：保证固定管理员始终在场、且级别为 manage、标签页全开。
 * 读和写都过这一层，避免被误删/误降级后没人能进配置页。
 */
/**
 * 新增标签页时的兼容：原本拥有「全部既有标签页」的成员，自动获得新标签页，
 * 避免新功能上线后所有人都看不到入口；只给全量成员补，部分授权的保持不动。
 */
const LEGACY_FULL_TABS: ConfigTab[] = ['section', 'craft', 'station', 'rest', 'owner'];
export function backfillLeaderTab(members: MemberPerm[] | undefined | null): MemberPerm[] {
  return (members ?? []).map((m) => {
    const tabs = m?.tabs ?? [];
    if (tabs.includes('leader')) return m;
    const hasAll = LEGACY_FULL_TABS.every((t) => tabs.includes(t));
    return hasAll ? { ...m, tabs: [...tabs, 'leader'] } : m;
  });
}

export function enforceProtectedAdmin(members: MemberPerm[] | undefined | null): MemberPerm[] {
  const list = (members ?? []).filter((m) => String(m?.userId ?? '').trim() !== PROTECTED_ADMIN_ID);
  const existing = (members ?? []).find((m) => String(m?.userId ?? '').trim() === PROTECTED_ADMIN_ID);
  return [
    {
      userId: PROTECTED_ADMIN_ID,
      name: existing?.name?.trim() || PROTECTED_ADMIN_NAME,
      level: 'manage',
      tabs: [...CONFIG_TABS],
    },
    ...list,
  ];
}
