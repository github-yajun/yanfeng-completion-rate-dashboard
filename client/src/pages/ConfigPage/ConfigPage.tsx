import React, { useEffect, useMemo, useState } from 'react';

import { fetchConfig, fetchLineNames, fetchMe, lookupMembers, saveConfig } from '../../api/config';
import { platformLoginUrl } from '../../lib/platform';
import {
  CONFIG_TABS,
  PROTECTED_ADMIN_ID,
  LEVEL_LABELS,
  hasAnyWrite,
  type ConfigLevel,
  type ConfigMe,
  type MemberPerm,
} from '../../../../shared/config-permission';
import type {
  BoardKey,
  CraftConfig,
  DashboardConfig,
  OwnerConfig,
  RestProfileConfig,
  SectionConfig,
  StationConfig,
  LineLeaderConfig,
} from '../../../../shared/dashboard-config';
import { BOARD_KEYS, BOARD_LABELS } from '../../../../shared/dashboard-config';
import './config.css';

type TabKey = 'section' | 'craft' | 'station' | 'rest' | 'owner' | 'leader';
type PageTab = TabKey | 'perm';

const TABS: { key: TabKey; label: string; hint: string }[] = [
  { key: 'section', label: '车间维护', hint: '车间 = 若干工序的汇总卡；本车间看板不显示车间卡（整体完成率已等于该车间）' },
  { key: 'craft', label: '工序维护', hint: '工序名称、休息制度、合格率红/绿阈值、所属看板（工序编号由系统自动生成）' },
  { key: 'station', label: '工位维护', hint: '工位代码 + 产线代码；产线名称取自 MES，只读；同一工位可挂多条产线' },
  { key: 'rest', label: '休息制度维护', hint: '休息时间段按 24 小时制填写，如 06:30-06:45,08:45-09:00；休息时长为各段合计；无休息为内置默认、不可修改' },
  { key: 'owner', label: '负责人维护', hint: '项目 / 零件号 / 零件描述 / 负责人；只有零件号完全命中才显示负责人' },
  { key: 'leader', label: '班组长维护', hint: '产线代码 / 线别为必填；班组长选填。产线名称取 MES，只读。线别显示在工位卡的产线代码右侧，班组长按当班（早班/晚班）显示在完成率下方' },
];

/** 批量粘贴的列说明（工序编号不对外暴露，由系统生成） */
const PASTE_COLUMNS: Record<TabKey, string[]> = {
  section: ['车间名称', '包含工序（中文名称，逗号分隔）', '其他看板（中文名称，逗号分隔，可留空）'],
  craft: ['工序名称', '休息制度 标准|无休息', '红阈值 95%', '绿阈值 98%', '严格上界 是|否', '看板（中文名称，逗号分隔）'],
  station: ['工位代码', '产线代码', '工序名称'],
  rest: ['制度名称', '休息时间段 如 06:30-06:45,08:45-09:00'],
  owner: ['项目', '零件号', '零件描述', '负责人'],
  leader: ['产线代码', '线别', '早班班组长', '晚班班组长'],
};

/** 看板 chip 用短名，避免长名把一行撑成三行 */
const BOARD_SHORT: Record<BoardKey, string> = {
  all: '首页',
  assembly: 'SMT装配',
  burncal: '烧录&标定',
  zpcj: '装配车间',
  zscj: '注塑车间',
};

const PAGE_SIZE = 50;

/** 车间 key 与其自身看板同名：本车间看板默认展示，因此不再作为可选项 */
const OWN_BOARD_OF: Record<string, BoardKey> = {
  zpcj: 'zpcj',
  zscj: 'zscj',
  assembly: 'assembly',
  burncal: 'burncal',
};

const splitList = (s: string) =>
  s
    .split(/[,，;；]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const pctText = (v: number) => `${(v * 100).toFixed(2).replace(/\.?0+$/, '')}%`;

/** 班次起点（分钟）：早班 06:30、夜班 18:30 */
const DAY_START = 6 * 60 + 30;
const NIGHT_START = 18 * 60 + 30;

const fmtClock = (min: number) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** 白/夜班偏移 → 24 小时制的时钟段清单（早班段在前、夜班段在后） */
const segsToClock = (day?: [number, number][], night?: [number, number][]) => {
  const list: string[] = [];
  (day ?? []).forEach(([a, b]) => list.push(`${fmtClock(DAY_START + a)}-${fmtClock(DAY_START + b)}`));
  (night ?? []).forEach(([a, b]) => list.push(`${fmtClock(NIGHT_START + a)}-${fmtClock(NIGHT_START + b)}`));
  return list.join(',');
};

/** 时钟段清单 → 白/夜班偏移；"18:29" / "06:29" 这类班次末尾按整点收敛 */
const clockToSegs = (text: string): { day: [number, number][]; night: [number, number][] } => {
  const day: [number, number][] = [];
  const night: [number, number][] = [];
  text
    .split(/[,，;；\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
    .forEach((item) => {
      const m = /^(\d{1,2}):(\d{2})\s*[-–~～至]\s*(\d{1,2}):(\d{2})$/.exec(item);
      if (!m) return;
      let start = Number(m[1]) * 60 + Number(m[2]);
      let end = Number(m[3]) * 60 + Number(m[4]);
      // 允许写成 06:15-06:29：班次末尾一律收敛到 06:30 / 18:30
      if (end === DAY_START - 1) end = DAY_START;
      if (end === NIGHT_START - 1) end = NIGHT_START;
      if (end <= start) end += 1440;
      if (end - start > 720) return;
      const inDay = start >= DAY_START && start < NIGHT_START;
      const base = inDay ? DAY_START : NIGHT_START;
      let a = start - base;
      let b = end - base;
      if (a < 0) a += 1440;
      if (b < 0) b += 1440;
      if (b > 720) return;
      (inDay ? day : night).push([a, b]);
    });
  day.sort((x, y) => x[0] - y[0]);
  night.sort((x, y) => x[0] - y[0]);
  return { day, night };
};

/** 休息合计分钟（白班 + 夜班） */
const totalRestMin = (day?: [number, number][], night?: [number, number][]) =>
  [...(day ?? []), ...(night ?? [])].reduce((t, [a, b]) => t + Math.max(0, b - a), 0);

/** 看板：支持中文名称或 board key */
function boardFromText(text: string): BoardKey | null {
  const t = text.trim();
  if (!t) return null;
  const byKey = BOARD_KEYS.find((b) => b === t);
  if (byKey) return byKey;
  const norm = (v: string) => v.replace(/\s/g, '');
  const byLabel = BOARD_KEYS.find((b) => norm(BOARD_LABELS[b]) === norm(t));
  if (byLabel) return byLabel;
  return BOARD_KEYS.find((b) => norm(BOARD_LABELS[b]).includes(norm(t))) ?? null;
}

export default function ConfigPage() {
  const [tab, setTab] = useState<PageTab>('section');
  const [config, setConfig] = useState<DashboardConfig | null>(null);
  const [storage, setStorage] = useState<'db' | 'default' | 'file'>('default');
  const [message, setMessage] = useState('');
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [lineNames, setLineNames] = useState<Record<string, string>>({});
  const [me, setMe] = useState<ConfigMe | null>(null);
  const [denied, setDenied] = useState(false);
  const [lookupQ, setLookupQ] = useState('');
  const [lookupList, setLookupList] = useState<
    { userId: string; name: string; email: string; department: string }[]
  >([]);
  const [lookupMsg, setLookupMsg] = useState('');
  const [looking, setLooking] = useState(false);
  const doLookup = async () => {
    const q = lookupQ.trim();
    if (!q) return;
    setLooking(true);
    setLookupMsg('');
    try {
      const list = await lookupMembers(q);
      setLookupList(list);
      if (!list.length) setLookupMsg('没找到匹配的人，试试完整邮箱或姓名');
    } catch (e: any) {
      setLookupList([]);
      setLookupMsg(e?.response?.data?.message ?? e?.message ?? '查询失败');
    } finally {
      setLooking(false);
    }
  };

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      // 先取身份与能力：没有任何标签页权限就不再拉配置，直接整页拦截
      const who = await fetchMe();
      setMe(who);
      if (!who || !Object.values(who.caps.tabs).some((v) => v !== 'none')) {
        setDenied(true);
        setLoading(false);
        return;
      }
      const res = await fetchConfig();
      setConfig(res.config);
      setStorage(res.storage);
      setMe(res.me ?? null);
      setMessage(res.message ?? '');
      // 默认落到第一个可写的标签页；都只读则落到第一个可读的
      const writable = TABS.find((t) => (res.me?.caps.tabs[t.key] ?? 'none') === 'write');
      const readable = TABS.find((t) => (res.me?.caps.tabs[t.key] ?? 'none') !== 'none');
      const first = writable ?? readable;
      if (first) setTab(first.key);
      setDirty(false);
      setSelected(new Set());
      // 产线名称来自 MES，异步补；取不到不影响配置本身
      fetchLineNames()
        .then((m) => setLineNames(m))
        .catch(() => setLineNames({}));
    } catch (e: any) {
      const status = e?.response?.status;
      if (status === 403) {
        setDenied(true);
        setMe(await fetchMe());
      } else {
        setError(e?.message ?? '读取配置失败');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const labelToKey = useMemo(() => {
    const m = new Map<string, string>();
    (config?.crafts ?? []).forEach((c) => {
      m.set(c.label.replace(/\s/g, ''), c.key);
      m.set(c.key, c.key);
    });
    return m;
  }, [config]);

  /** 中文工序名 → 工序 key；认不出来就原样返回（界面上仍可再选） */
  const resolveCraft = (text: string): string => {
    const t = text.trim();
    if (!t) return '';
    return labelToKey.get(t.replace(/\s/g, '')) ?? t;
  };

  const rows: any[] = useMemo(() => {
    if (!config) return [];
    if (tab === 'section') return config.sections;
    if (tab === 'craft') return config.crafts;
    if (tab === 'station') return config.stations;
    if (tab === 'rest') return config.restProfiles;
    if (tab === 'leader') return config.leaders ?? [];
    return config.owners;
  }, [config, tab]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toUpperCase();
    if (!kw) return rows.map((r, i) => ({ r, i }));
    return rows
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => JSON.stringify(r).toUpperCase().includes(kw));
  }, [rows, keyword]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const current = Math.min(page, pageCount - 1);
  const view = filtered.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);

  const patch = (updater: (draft: DashboardConfig) => void) => {
    setConfig((prev) => {
      if (!prev) return prev;
      const draft: DashboardConfig = JSON.parse(JSON.stringify(prev));
      updater(draft);
      return draft;
    });
    setDirty(true);
  };

  const removeSelected = () => {
    if (!selected.size) return;
    patch((draft) => {
      const list: any[] =
        tab === 'section'
          ? draft.sections
          : tab === 'craft'
            ? draft.crafts
            : tab === 'station'
              ? draft.stations
              : draft.owners;
      const keep = list.filter((item, idx) => {
        if (tab === 'rest' && (item as any).key === 'none') return true; // 无休息为内置默认，不可删除
        return !selected.has(idx);
      });
      if (tab === 'section') draft.sections = keep as SectionConfig[];
      else if (tab === 'craft') draft.crafts = keep as CraftConfig[];
      else if (tab === 'station') draft.stations = keep as StationConfig[];
      else if (tab === 'rest') draft.restProfiles = keep as RestProfileConfig[];
      else if (tab === 'leader') draft.leaders = keep as LineLeaderConfig[];
      else draft.owners = keep as OwnerConfig[];
    });
    setSelected(new Set());
  };

  /** 新工序编号：c1、c2…（不对外展示） */
  const nextCraftKey = (list: CraftConfig[]) => {
    let n = 1;
    const used = new Set(list.map((c) => c.key));
    while (used.has(`c${n}`)) n += 1;
    return `c${n}`;
  };

  /** 单个维护：在列表头部插入一条空白记录，直接在上面编辑 */
  const addRow = () => {
    patch((d) => {
      if (tab === 'section') {
        let n = 1;
        while (d.sections.some((x) => x.key === `sec${n}`)) n += 1;
        d.sections.unshift({ key: `sec${n}`, label: '新车间', crafts: [], boards: ['all'] });
      } else if (tab === 'craft') {
        d.crafts.push({
          key: nextCraftKey(d.crafts),
          label: '新工序',
          rest: d.restProfiles.some((p) => p.key === 'none') ? 'none' : (d.restProfiles[0]?.key ?? 'none'),
          passRed: 0.95,
          passGreen: 0.98,
          greenStrict: false,
          boards: ['all'],
        });
      } else if (tab === 'station') {
        d.stations.unshift({ station: '', line: '', craft: d.crafts[0]?.key ?? '', enabled: true });
      } else if (tab === 'rest') {
        let n = 1;
        while (d.restProfiles.some((x) => x.key === `r${n}`)) n += 1;
        d.restProfiles.unshift({ key: `r${n}`, label: '新休息制度', day: [], night: [] });
      } else if (tab === 'leader') {
        d.leaders = d.leaders ?? [];
        d.leaders.unshift({ lineCode: '', level: '', dayLeader: '', nightLeader: '' });
      } else {
        d.owners.unshift({ project: '', part: '', desc: '', owner: '' });
      }
    });
    setPage(0);
  };

  const parsePaste = (): { rows: any[]; bad: number } => {
    const out: any[] = [];
    let bad = 0;
    const drafts: CraftConfig[] = config ? JSON.parse(JSON.stringify(config.crafts)) : [];
    const draftsRest: RestProfileConfig[] = config ? JSON.parse(JSON.stringify(config.restProfiles)) : [];

    pasteText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .forEach((line) => {
        const cells = line.split(/\t|,|，/).map((c) => c.trim());
        if (tab === 'section') {
          if (!cells[0]) return bad++;
          const own = OWN_BOARD_OF[cells[0]];
          const boards = splitList(cells[2] ?? '')
            .map(boardFromText)
            .filter((b): b is BoardKey => !!b);
          if (own && !boards.includes(own)) boards.unshift(own);
          if (!boards.length) boards.push('all');
          out.push({
            key: cells[0],
            label: cells[0],
            crafts: splitList(cells[1] ?? '').map(resolveCraft),
            boards,
          });
        } else if (tab === 'craft') {
          if (!cells[0]) return bad++;
          const rest: 'standard' | 'none' = /无休息|none/i.test((cells[1] ?? '').replace(/\s/g, ''))
            ? 'none'
            : 'standard';
          const pct = (v: string, d: number) => {
            const n = Number(String(v).replace('%', ''));
            if (!Number.isFinite(n)) return d;
            return n > 1 ? n / 100 : n;
          };
          const strict = /^(是|1|true|y|yes)$/i.test((cells[4] ?? '').trim());
          const boards = splitList(cells[5] ?? '')
            .map(boardFromText)
            .filter((b): b is BoardKey => !!b);
          const exist = drafts.find((c) => c.label === cells[0]);
          if (exist) {
            const item: CraftConfig = {
              ...exist,
              rest,
              passRed: pct(cells[2] ?? '', exist.passRed),
              passGreen: pct(cells[3] ?? '', exist.passGreen),
              greenStrict: strict,
              boards: boards.length ? boards : exist.boards,
            };
            out.push(item);
          } else {
            const item: CraftConfig = {
              key: nextCraftKey(drafts),
              label: cells[0],
              rest,
              passRed: pct(cells[2] ?? '', 0.95),
              passGreen: pct(cells[3] ?? '', 0.98),
              greenStrict: strict,
              boards: boards.length ? boards : ['all'],
            };
            drafts.push(item);
            out.push(item);
          }
        } else if (tab === 'station') {
          if (!cells[0] || !cells[1]) return bad++;
          // 粘贴格式不变（不含「是否显示」）：新行默认显示，已存在的行保留原开关
          out.push({ station: cells[0], line: cells[1], craft: resolveCraft(cells[2] ?? ''), enabled: true });
        } else if (tab === 'rest') {
          if (!cells[0]) return bad++;
          const exist = draftsRest.find((r) => r.label === cells[0]);
          const { day, night } = clockToSegs(cells[1] ?? '');
          if (exist) {
            out.push({ ...exist, day, night });
          } else {
            let n = 1;
            while (draftsRest.some((r) => r.key === `r${n}`)) n += 1;
            const item: RestProfileConfig = { key: `r${n}`, label: cells[0], day, night };
            draftsRest.push(item);
            out.push(item);
          }
        } else {
          if (!cells[1]) return bad++;
          out.push({ project: cells[0], part: cells[1], desc: cells[2] ?? '', owner: cells[3] ?? '' });
        }
      });
    return { rows: out, bad };
  };

  const applyPaste = () => {
    const { rows: parsed, bad } = parsePaste();
    if (!parsed.length) {
      window.alert(`没有解析到有效行${bad ? `（${bad} 行格式不对）` : ''}`);
      return;
    }
    patch((draft) => {
      if (tab === 'section') {
        parsed.forEach((p) => {
          const idx = draft.sections.findIndex((s) => s.key === p.key);
          if (idx >= 0) draft.sections[idx] = { ...draft.sections[idx], ...p };
          else draft.sections.push(p);
        });
      } else if (tab === 'craft') {
        parsed.forEach((p) => {
          const idx = draft.crafts.findIndex((c) => c.key === p.key);
          if (idx >= 0) draft.crafts[idx] = { ...draft.crafts[idx], ...p };
          else draft.crafts.push(p);
        });
      } else if (tab === 'station') {
        parsed.forEach((p) => {
          const idx = draft.stations.findIndex((s) => s.station === p.station && s.line === p.line);
          if (idx >= 0) {
            // 粘贴不含「是否显示」，覆盖时保留原开关
            draft.stations[idx] = { ...draft.stations[idx], ...p, enabled: draft.stations[idx].enabled };
          } else {
            draft.stations.push(p);
          }
        });
      } else if (tab === 'rest') {
        parsed.forEach((p) => {
          const idx = draft.restProfiles.findIndex((r) => r.key === p.key);
          if (idx >= 0) draft.restProfiles[idx] = { ...draft.restProfiles[idx], ...p };
          else draft.restProfiles.push(p);
        });
      } else {
        parsed.forEach((p) => {
          const key = p.part.toUpperCase().replace(/\s+/g, '');
          const idx = draft.owners.findIndex((o) => o.part.toUpperCase().replace(/\s+/g, '') === key);
          if (idx >= 0) draft.owners[idx] = { ...draft.owners[idx], ...p };
          else draft.owners.push(p);
        });
      }
    });
    setPasteOpen(false);
    setPasteText('');
    setPage(0);
  };

  const onSave = async () => {
    if (!config) return;
    setSaving(true);
    setError('');
    try {
      const res = await saveConfig(config);
      setConfig(res.config);
      setStorage(res.storage);
      setMessage(res.message ?? '');
      setDirty(false);
    } catch (e: any) {
      setError(e?.response?.data?.error?.message ?? e?.message ?? '保存失败');
    } finally {
      setSaving(false);
    }
  };

  // 权限：只渲染有权限的标签页；一个都没有则整页拦截
  const baseTabs = TABS.filter((t) => (me?.caps.tabs[t.key] ?? 'none') !== 'none');
  const allowedTabs: { key: PageTab; label: string; hint: string }[] = me?.caps.canManage
    ? [...baseTabs, { key: 'perm', label: '权限管理', hint: '角色由妙搭平台管理，这里只做说明与核对' }]
    : baseTabs;
  const isPerm = tab === 'perm';
  const currentCap = isPerm ? 'write' : (me?.caps.tabs[tab as TabKey] ?? 'none');
  const readOnly = currentCap !== 'write';
  const canSave = !!me && hasAnyWrite(me.caps);

  const allChecked = view.length > 0 && view.every(({ i }) => selected.has(i));
  const preview = pasteOpen ? parsePaste() : { rows: [], bad: 0 };

  if (denied) {
    const needLogin = !me?.userId;
    const loginHref = platformLoginUrl();
    return (
      <div className="cfg-denied">
        <div className="cfg-denied-card">
          <div className="cfg-denied-title">{needLogin ? '需要登录' : '无维护权限'}</div>
          <div className="cfg-denied-text">
            {needLogin
              ? '当前浏览器还没有飞书登录态，无法识别你的账号。点下方按钮用飞书账号登录后，再回到本页。'
              : me?.message
                ? `当前账号没有被授予看板配置的维护权限（${me.message}）`
                : '当前账号没有被授予看板配置的维护权限，请联系管理员把你加入「权限管理」名单。'}
            <div className="cfg-denied-id">当前账号：{me?.userId ?? '未识别'}</div>
          </div>
          {needLogin ? (
            <a className="cfg-btn cfg-btn--primary cfg-login-btn" href={loginHref}>
              去飞书登录
            </a>
          ) : (
            <a className="cfg-btn cfg-btn--primary" href="./">
              返回看板
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="cfg-page">
      <header className="cfg-head">
        <div>
          <div className="cfg-title">看板配置</div>
          <div className="cfg-sub">
            车间 / 工序 / 工位 / 负责人 四类基础数据，保存后看板 5 秒内生效
            {storage === 'default' && <span className="cfg-badge cfg-badge--warn">本地预览模式</span>}
            {dirty && <span className="cfg-badge cfg-badge--dirty">有未保存改动</span>}
          </div>
        </div>
        <div className="cfg-actions">
          <button type="button" className="cfg-btn" onClick={() => void load()} disabled={loading || saving}>
            重新载入
          </button>
          <button
            type="button"
            className="cfg-btn cfg-btn--primary"
            onClick={() => void onSave()}
            disabled={!dirty || saving || !canSave}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </header>

      {message && <div className="cfg-banner">{message}</div>}
      {error && <div className="cfg-banner cfg-banner--err">{error}</div>}

      <nav className="cfg-tabs">
        {allowedTabs.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`cfg-tab${tab === t.key ? ' is-active' : ''}`}
            onClick={() => {
              setTab(t.key);
              setPage(0);
              setKeyword('');
              setSelected(new Set());
            }}
          >
            {t.label}
            {t.key !== 'perm' && (me?.caps.tabs[t.key as TabKey] ?? 'none') !== 'write' && (
              <span className="cfg-ro">只读</span>
            )}
            <span className="cfg-tab-count">
              {t.key === 'perm' ? '' : config
                ? t.key === 'section'
                  ? config.sections.length
                  : t.key === 'craft'
                    ? config.crafts.length
                    : t.key === 'station'
                      ? config.stations.length
                      : t.key === 'rest'
                        ? config.restProfiles.length
                        : t.key === 'leader'
                          ? (config.leaders ?? []).length
                          : config.owners.length
                : 0}
            </span>
          </button>
        ))}
      </nav>

      {isPerm && (
        <div className="cfg-perm">
          <div className="cfg-perm-note">
            名单存在应用自己的配置表里，不依赖平台角色服务。级别决定读写：<b>可阅读</b> = 只读；
            <b>可编辑</b> = 可改；<b>可管理</b> = 可改并可维护本页名单。「可访问标签页」没勾的页对该成员完全隐藏。
          </div>
          <div className="cfg-lookup">
            <input
              className="cfg-input cfg-lookup-input"
              placeholder="输入飞书邮箱或姓名，如 wei.jiang12@yanfeng.com"
              value={lookupQ}
              onChange={(e) => setLookupQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void doLookup();
              }}
            />
            <button type="button" className="cfg-btn" onClick={() => void doLookup()} disabled={looking}>
              {looking ? '查询中…' : '查人'}
            </button>
            {lookupList.length > 0 && (
              <div className="cfg-lookup-res">
                {lookupList.map((u) => (
                  <button
                    key={u.userId}
                    type="button"
                    className="cfg-lookup-item"
                    title={`${u.email}　${u.department}　ID: ${u.userId}`}
                    onClick={() => {
                      patch((d) => {
                        if (d.permissions.members.some((m) => m.userId === u.userId)) return;
                        d.permissions.members.push({
                          userId: u.userId,
                          name: u.name || u.email,
                          level: 'read',
                          tabs: ['section'],
                        });
                      });
                      setLookupList([]);
                      setLookupQ('');
                    }}
                  >
                    <b>{u.name || u.email}</b>
                    <span>{u.email}</span>
                    <i>+ 添加</i>
                  </button>
                ))}
              </div>
            )}
            {lookupMsg && <div className="cfg-lookup-msg">{lookupMsg}</div>}
          </div>
          <table className="cfg-table cfg-role-table">
            <thead>
              <tr>
                <th>用户 ID</th>
                <th>姓名 / 备注</th>
                <th>级别</th>
                <th>可访问标签页</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {(config?.permissions?.members ?? []).map((m, i) => (
                <tr key={m.userId + i}>
                  <td>
                    <input
                      className="cfg-input cfg-input--mono"
                      value={m.userId}
                      placeholder="如 7281570041630392348"
                      onChange={(e) =>
                        patch((d) => {
                          d.permissions.members[i].userId = e.target.value;
                        })
                      }
                    />
                  </td>
                  <td>
                    <input
                      className="cfg-input"
                      value={m.name}
                      placeholder="张三"
                      onChange={(e) =>
                        patch((d) => {
                          d.permissions.members[i].name = e.target.value;
                        })
                      }
                    />
                  </td>
                  <td>
                    <select
                      className="cfg-input"
                      value={m.level}
                      disabled={m.userId === PROTECTED_ADMIN_ID}
                      title={m.userId === PROTECTED_ADMIN_ID ? '固定管理员，级别不可修改' : undefined}
                      onChange={(e) =>
                        patch((d) => {
                          d.permissions.members[i].level = e.target.value as ConfigLevel;
                        })
                      }
                    >
                      {(['read', 'edit', 'manage'] as ConfigLevel[]).map((lv) => (
                        <option key={lv} value={lv}>
                          {LEVEL_LABELS[lv]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <div className="cfg-chips">
                      {CONFIG_TABS.map((t) => {
                        const on = (m.tabs ?? []).includes(t);
                        return (
                          <button
                            key={t}
                            type="button"
                            className={`cfg-chip${on ? ' is-on' : ''}`}
                            onClick={() =>
                              patch((d) => {
                                const cur = d.permissions.members[i].tabs ?? [];
                                d.permissions.members[i].tabs = on
                                  ? cur.filter((x) => x !== t)
                                  : [...cur, t];
                              })
                            }
                          >
                            {TABS.find((x) => x.key === t)?.label ?? t}
                          </button>
                        );
                      })}
                    </div>
                  </td>
                  <td>
                    {m.userId === PROTECTED_ADMIN_ID ? (
                      <span className="cfg-perm-lock">固定管理员</span>
                    ) : (
                      <button
                        type="button"
                        className="cfg-btn cfg-btn--danger"
                        onClick={() =>
                          patch((d) => {
                            d.permissions.members.splice(i, 1);
                          })
                        }
                      >
                        删除
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="cfg-perm-foot">
            <button
              type="button"
              className="cfg-btn"
              onClick={() =>
                patch((d) => {
                  const member: MemberPerm = { userId: '', name: '', level: 'read', tabs: ['section'] };
                  d.permissions.members.push(member);
                })
              }
            >
              新增成员
            </button>
            <span className="cfg-perm-note" style={{ margin: 0 }}>
              当前账号：{me?.userId ?? '未识别'}
              {me?.caps.level ? `　级别：${LEVEL_LABELS[me.caps.level]}` : ''}
              {me?.source === 'bootstrap' ? '　（首次认领的管理员）' : ''}
            </span>
          </div>
        </div>
      )}

      <div className={isPerm ? 'cfg-perm-hidden' : undefined}>
      <div className="cfg-toolbar">
        <span className="cfg-hint">{TABS.find((t) => t.key === tab)?.hint}</span>
        <div className="cfg-toolbar-right">
          <input
            className="cfg-search"
            placeholder="搜索…"
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(0);
            }}
          />
          <button type="button" className="cfg-btn" onClick={addRow} disabled={readOnly}>
            新增
          </button>
          <button type="button" className="cfg-btn" onClick={() => setPasteOpen(true)} disabled={readOnly}>
            批量粘贴
          </button>
          <button
            type="button"
            className="cfg-btn cfg-btn--danger"
            onClick={removeSelected}
            disabled={!selected.size}
          >
            批量删除{selected.size ? `（${selected.size}）` : ''}
          </button>
        </div>
      </div>

      <div className="cfg-table-wrap">
        {loading ? (
          <div className="cfg-empty">正在读取配置…</div>
        ) : (
          <table className={`cfg-table cfg-table--${tab}${readOnly ? ' is-readonly' : ''}`}>
            <thead>
              <tr>
                <th className="cfg-col-check">
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={(e) => {
                      const next = new Set(selected);
                      view.forEach(({ i }) => (e.target.checked ? next.add(i) : next.delete(i)));
                      setSelected(next);
                    }}
                  />
                </th>
                {tab === 'section' && (
                  <>
                    <th>车间名称</th>
                    <th>包含工序</th>
                    <th>出现在看板</th>
                  </>
                )}
                {tab === 'craft' && (
                  <>
                    <th>工序名称</th>
                    <th>休息制度</th>
                    <th className="num">红 &lt;</th>
                    <th className="num">绿 ≥</th>
                    <th>严格上界</th>
                    <th>出现在看板</th>
                  </>
                )}
                {tab === 'station' && (
                  <>
                    <th>工位代码</th>
                    <th>产线代码</th>
                    <th>产线名称</th>
                    <th>所属工序</th>
                    <th>是否显示</th>
                  </>
                )}
                {tab === 'rest' && (
                  <>
                    <th>制度名称</th>
                    <th>休息时间段</th>
                    <th className="num">休息时长</th>
                  </>
                )}
                {tab === 'owner' && (
                  <>
                    <th>项目</th>
                    <th>零件号</th>
                    <th>零件描述</th>
                    <th>负责人</th>
                  </>
                )}
                {tab === 'leader' && (
                  <>
                    <th>
                      产线代码 <i className="cfg-required">*</i>
                    </th>
                    <th>产线名称</th>
                    <th>
                      线别 <i className="cfg-required">*</i>
                    </th>
                    <th>早班班组长</th>
                    <th>晚班班组长</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {view.map(({ r, i }) => (
                <tr key={i} className={selected.has(i) ? 'is-selected' : undefined}>
                  <td className="cfg-col-check">
                    <input
                      type="checkbox"
                      checked={selected.has(i)}
                      disabled={tab === 'rest' && r.key === 'none'}
                      title={tab === 'rest' && r.key === 'none' ? '无休息为默认制度，不可删除' : undefined}
                      onChange={(e) => {
                        const next = new Set(selected);
                        e.target.checked ? next.add(i) : next.delete(i);
                        setSelected(next);
                      }}
                    />
                  </td>
                  {tab === 'section' && (
                    <>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.label}
                          onChange={(e) =>
                            patch((d) => {
                              d.sections[i].label = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td>
                        <div className="cfg-chips">
                          {(config?.crafts ?? []).map((c) => {
                            const on = (r.crafts ?? []).includes(c.key);
                            return (
                              <button
                                key={c.key}
                                type="button"
                                className={`cfg-chip${on ? ' is-on' : ''}`}
                                onClick={() =>
                                  patch((d) => {
                                    const cur = d.sections[i].crafts ?? [];
                                    d.sections[i].crafts = on
                                      ? cur.filter((k) => k !== c.key)
                                      : [...cur, c.key];
                                  })
                                }
                              >
                                {c.label}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                      <td>
                        <div className="cfg-boards">
                          {BOARD_KEYS.filter((b) => b !== OWN_BOARD_OF[r.key]).map((b) => {
                            const on = (r.boards ?? []).includes(b);
                            return (
                              <button
                                key={b}
                                type="button"
                                className={`cfg-chip${on ? ' is-on' : ''}`}
                                title={BOARD_LABELS[b]}
                                onClick={() =>
                                  patch((d) => {
                                    const cur = d.sections[i].boards ?? [];
                                    d.sections[i].boards = on
                                      ? cur.filter((x) => x !== b)
                                      : [...cur, b];
                                  })
                                }
                              >
                                {BOARD_SHORT[b]}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                    </>
                  )}
                  {tab === 'craft' && (
                    <>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.label}
                          onChange={(e) =>
                            patch((d) => {
                              d.crafts[i].label = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td>
                        <select
                          className="cfg-input"
                          value={r.rest}
                          onChange={(e) =>
                            patch((d) => {
                              d.crafts[i].rest = e.target.value;
                            })
                          }
                        >
                          {(config?.restProfiles ?? []).map((p) => (
                            <option key={p.key} value={p.key}>
                              {p.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="num">
                        <input
                          className="cfg-input cfg-input--num"
                          defaultValue={pctText(r.passRed)}
                          onChange={(e) =>
                            patch((d) => {
                              const n = Number(e.target.value.replace('%', ''));
                              if (Number.isFinite(n)) d.crafts[i].passRed = n > 1 ? n / 100 : n;
                            })
                          }
                        />
                      </td>
                      <td className="num">
                        <input
                          className="cfg-input cfg-input--num"
                          defaultValue={pctText(r.passGreen)}
                          onChange={(e) =>
                            patch((d) => {
                              const n = Number(e.target.value.replace('%', ''));
                              if (Number.isFinite(n)) d.crafts[i].passGreen = n > 1 ? n / 100 : n;
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={!!r.greenStrict}
                          onChange={(e) =>
                            patch((d) => {
                              d.crafts[i].greenStrict = e.target.checked;
                            })
                          }
                        />
                      </td>
                      <td>
                        <div className="cfg-boards">
                          {BOARD_KEYS.map((b) => {
                            const on = (r.boards ?? []).includes(b);
                            return (
                              <button
                                key={b}
                                type="button"
                                className={`cfg-chip${on ? ' is-on' : ''}`}
                                title={BOARD_LABELS[b]}
                                onClick={() =>
                                  patch((d) => {
                                    const cur = d.crafts[i].boards ?? [];
                                    d.crafts[i].boards = on
                                      ? cur.filter((x) => x !== b)
                                      : [...cur, b];
                                  })
                                }
                              >
                                {BOARD_SHORT[b]}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                    </>
                  )}
                  {tab === 'station' && (
                    <>
                      <td>
                        <input
                          className="cfg-input cfg-input--mono"
                          value={r.station}
                          onChange={(e) =>
                            patch((d) => {
                              d.stations[i].station = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="cfg-input cfg-input--mono"
                          value={r.line}
                          onChange={(e) =>
                            patch((d) => {
                              d.stations[i].line = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td className="cfg-linename" title={lineNames[r.line] ?? 'MES 未找到该产线'}>
                        {lineNames[r.line] || '—'}
                      </td>
                      <td>
                        <select
                          className="cfg-input"
                          value={r.craft}
                          onChange={(e) =>
                            patch((d) => {
                              d.stations[i].craft = e.target.value;
                            })
                          }
                        >
                          <option value="">（未指定）</option>
                          {(config?.crafts ?? []).map((c) => (
                            <option key={c.key} value={c.key}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select
                          className={`cfg-input${r.enabled === false ? ' is-off' : ''}`}
                          value={r.enabled === false ? '0' : '1'}
                          onChange={(e) =>
                            patch((d) => {
                              d.stations[i].enabled = e.target.value === '1';
                            })
                          }
                        >
                          <option value="1">是</option>
                          <option value="0">否</option>
                        </select>
                      </td>
                    </>
                  )}
                  {tab === 'rest' && (
                    <>
                      <td className={tab === 'rest' && r.key === 'none' ? 'cfg-locked' : undefined}>
                        {tab === 'rest' && r.key === 'none' ? (
                          r.label
                        ) : (
                          <input
                            className="cfg-input"
                            value={r.label}
                            onChange={(e) =>
                              patch((d) => {
                                d.restProfiles[i].label = e.target.value;
                              })
                            }
                          />
                        )}
                      </td>
                      <td className={tab === 'rest' && r.key === 'none' ? 'cfg-locked' : undefined}>
                        {tab === 'rest' && r.key === 'none' ? (
                          '无'
                        ) : (
                          <input
                            key={r.key + '-segs'}
                            className="cfg-input cfg-input--mono"
                            defaultValue={segsToClock(r.day, r.night)}
                            placeholder="如 06:30-06:45,08:45-09:00"
                            onBlur={(e) =>
                              patch((d) => {
                                const v = clockToSegs(e.target.value);
                                d.restProfiles[i].day = v.day;
                                d.restProfiles[i].night = v.night;
                              })
                            }
                          />
                        )}
                      </td>
                      <td className="num cfg-netmin">{totalRestMin(r.day, r.night)}</td>
                    </>
                  )}
                  {tab === 'owner' && (
                    <>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.project}
                          onChange={(e) =>
                            patch((d) => {
                              d.owners[i].project = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="cfg-input cfg-input--mono"
                          value={r.part}
                          onChange={(e) =>
                            patch((d) => {
                              d.owners[i].part = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.desc ?? ''}
                          onChange={(e) =>
                            patch((d) => {
                              d.owners[i].desc = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.owner}
                          onChange={(e) =>
                            patch((d) => {
                              d.owners[i].owner = e.target.value;
                            })
                          }
                        />
                      </td>
                    </>
                  )}
                  {tab === 'leader' && (
                    <>
                      <td>
                        <input
                          className="cfg-input cfg-input--mono"
                          value={r.lineCode}
                          placeholder="如 L28C108CB"
                          onChange={(e) =>
                            patch((d) => {
                              d.leaders[i].lineCode = e.target.value.toUpperCase();
                            })
                          }
                        />
                      </td>
                      <td className="cfg-line-name" title={lineNames[r.lineCode] ?? ''}>
                        {lineNames[r.lineCode] ?? '—'}
                      </td>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.level}
                          placeholder="如 A01"
                          onChange={(e) =>
                            patch((d) => {
                              d.leaders[i].level = e.target.value.toUpperCase();
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.dayLeader}
                          onChange={(e) =>
                            patch((d) => {
                              d.leaders[i].dayLeader = e.target.value;
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          className="cfg-input"
                          value={r.nightLeader}
                          onChange={(e) =>
                            patch((d) => {
                              d.leaders[i].nightLeader = e.target.value;
                            })
                          }
                        />
                      </td>
                    </>
                  )}
                </tr>
              ))}
              {!view.length && (
                <tr>
                  <td colSpan={10} className="cfg-empty">
                    没有数据
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </div>

      <footer className="cfg-foot">
        <span>
          共 {filtered.length} 条{keyword ? `（全部 ${rows.length} 条）` : ''}
        </span>
        <div className="cfg-pager">
          <button type="button" className="cfg-btn" disabled={current <= 0} onClick={() => setPage(current - 1)}>
            上一页
          </button>
          <span>
            {current + 1} / {pageCount}
          </span>
          <button
            type="button"
            className="cfg-btn"
            disabled={current >= pageCount - 1}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </button>
        </div>
      </footer>
      </div>

      {pasteOpen && (
        <div className="cfg-modal-mask" onClick={() => setPasteOpen(false)}>
          <div className="cfg-modal" onClick={(e) => e.stopPropagation()}>
            <div className="cfg-modal-title">批量粘贴 · {TABS.find((t) => t.key === tab)?.label}</div>
            <div className="cfg-modal-desc">
              每行一条，列之间用 <b>Tab</b> 或 <b>逗号</b> 分隔，顺序为：
              <ol>
                {PASTE_COLUMNS[tab].map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ol>
              已存在的记录（车间名称 / 工序名称 / 工位+产线 / 零件号）会被覆盖，其余追加。
              {tab === 'craft' && ' 工序编号由系统自动生成，无需填写。'}
            </div>
            <textarea
              className="cfg-textarea"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={'示例：\n' + PASTE_COLUMNS[tab].join('\t')}
            />
            <div className="cfg-modal-foot">
              <span className="cfg-hint">
                识别到 {preview.rows.length} 行{preview.bad ? `，${preview.bad} 行格式不对` : ''}
              </span>
              <div>
                <button type="button" className="cfg-btn" onClick={() => setPasteOpen(false)}>
                  取消
                </button>
                <button type="button" className="cfg-btn cfg-btn--primary" onClick={applyPaste}>
                  导入
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
