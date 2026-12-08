/** 配置页可维护的标签页 */
export type ConfigTab = 'section' | 'craft' | 'station' | 'rest' | 'owner';

export const CONFIG_TABS: ConfigTab[] = ['section', 'craft', 'station', 'rest', 'owner'];

/** 角色级别：可阅读 / 可编辑 / 可管理 */
export type ConfigLevel = 'read' | 'edit' | 'manage';

export const LEVEL_LABELS: Record<ConfigLevel, string> = {
  read: '可阅读',
  edit: '可编辑',
  manage: '可管理',
};

/**
 * 一个角色 = 级别 + 可访问的标签页。
 * 平台只存角色本身（bizID/名称/成员），级别与标签页范围由这张表定义、可在配置页维护。
 */
export interface RolePerm {
  /** 与妙搭平台角色 bizID 对应 */
  bizID: string;
  name: string;
  level: ConfigLevel;
  /** 可访问的标签页；不在这里的标签页对该角色完全隐藏 */
  tabs: ConfigTab[];
  /** 内置角色（不可删除、不可改 bizID，只能改级别与标签页） */
  builtin?: boolean;
}

/** 出厂默认的三个角色：只读 / 编辑 / 管理，默认都能访问全部标签页 */
export const DEFAULT_ROLE_PERMS: RolePerm[] = [
  { bizID: 'cfg_admin', name: '看板配置-管理员', level: 'manage', tabs: [...CONFIG_TABS], builtin: true },
  { bizID: 'cfg_editor', name: '看板配置-编辑', level: 'edit', tabs: [...CONFIG_TABS], builtin: true },
  { bizID: 'cfg_viewer', name: '看板配置-只读', level: 'read', tabs: [...CONFIG_TABS], builtin: true },
];

/** 单个标签页的最终权限 */
export type Cap = 'none' | 'read' | 'write';

export interface ConfigCaps {
  tabs: Record<ConfigTab, Cap>;
  /** 能否进入权限管理（可管理级别） */
  canManage: boolean;
  /** 生效级别（多角色取最高） */
  level: ConfigLevel | null;
}

export interface ConfigMe {
  userId: string | null;
  userName: string | null;
  roles: string[];
  caps: ConfigCaps;
  source: 'platform' | 'fallback' | 'preview';
  message?: string;
}

const LEVEL_RANK: Record<ConfigLevel, number> = { read: 1, edit: 2, manage: 3 };

const emptyTabs = (): Record<ConfigTab, Cap> => ({
  section: 'none',
  craft: 'none',
  station: 'none',
  rest: 'none',
  owner: 'none',
});

export const emptyCaps = (): ConfigCaps => ({ tabs: emptyTabs(), canManage: false, level: null });

/**
 * 由「用户所属平台角色」+「角色配置」算出实际能力：
 *  - 级别取最高（manage > edit > read）
 *  - 可访问标签页取并集
 *  - 级别为 read 时标签页只读，edit / manage 时可写
 */
export function capsFor(userRoles: string[], rolePerms: RolePerm[]): ConfigCaps {
  const matched = (rolePerms ?? []).filter((r) => userRoles.includes(r.bizID));
  if (!matched.length) return emptyCaps();

  const level = matched.reduce<ConfigLevel>(
    (acc, r) => (LEVEL_RANK[r.level] > LEVEL_RANK[acc] ? r.level : acc),
    'read',
  );
  const tabs = new Set<ConfigTab>();
  matched.forEach((r) => (r.tabs ?? []).forEach((t) => tabs.add(t)));

  const caps = emptyCaps();
  caps.level = level;
  caps.canManage = level === 'manage';
  CONFIG_TABS.forEach((t) => {
    if (!tabs.has(t)) return;
    caps.tabs[t] = level === 'read' ? 'read' : 'write';
  });
  return caps;
}

/** 是否有任意标签页可读（决定能不能进配置页） */
export const hasAnyRead = (caps: ConfigCaps) => CONFIG_TABS.some((t) => caps.tabs[t] !== 'none');

/** 是否有任意标签页可写（决定要不要显示保存按钮） */
export const hasAnyWrite = (caps: ConfigCaps) => CONFIG_TABS.some((t) => caps.tabs[t] === 'write');
