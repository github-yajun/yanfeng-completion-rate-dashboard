import { useNavigate } from 'react-router-dom';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  fetchDashboard,
  type BoardKey,
  type DashboardData,
  type Station,
} from '@client/src/api/dashboard';

const LOGO = '/spark/app/app_17k6t7t412g/runtime/api/v1/storage/object/bucket_aadlcaurlichq/1883475102139603.png';
const PATTERN = '/spark/app/app_17k6t7t412g/runtime/api/v1/storage/object/bucket_aadlcaurlichq/1883475113946132.png';

// 自动滚动速度 36px/s；用户手动滚动停止 15 秒后恢复自动滚动
const AUTO_SCROLL_SPEED = 36;
const RESUME_DELAY = 15000;
// 工单详情浮层打开后 6 秒自动关闭
const DETAIL_AUTO_CLOSE = 6000;

/**
 * 看板清单：副标题（为空表示该页不显示副标题）。
 * 页面之间不做底部导航，切换只走地址：/ = 全部工序、/smt-hjzp、/smt-slbd、/zpcj。
 */
/** 副标题下拉菜单：每个条目标题 = 对应看板的副标题 */
const SUBTITLE_MENU: { label: string; path: string; match: { board?: BoardKey; filter?: BoardFilter } }[] = [
  { label: '银河路工厂', path: '/', match: { board: 'all' } },
  { label: '装配车间', path: '/zpcj', match: { board: 'zpcj' } },
  { label: '注塑车间', path: '/zscj', match: { board: 'zscj' } },
  { label: 'SMT装配车间', path: '/smt-hjzp', match: { board: 'assembly' } },
  { label: '烧录&标定车间', path: '/smt-slbd', match: { board: 'burncal' } },
  // 以下两项按数据动态显示
  { label: '异常停机', path: '/yctj', match: { board: 'all', filter: 'down' } },
  { label: '延班生产', path: '/ybsc', match: { board: 'all', filter: 'handover' } },
  { label: '合格率异常', path: '/hglyc', match: { board: 'all', filter: 'pass' } },
];

const BOARDS: { key: BoardKey; subtitle: string }[] = [
  { key: 'all', subtitle: '' },
  { key: 'assembly', subtitle: '自动装配线 & 焊接' },
  { key: 'burncal', subtitle: '烧录 & 标定' },
  { key: 'zpcj', subtitle: '装配车间' },
  { key: 'zscj', subtitle: '注塑车间' },
];

const COLORS = {
  ok: '#009A44',
  okText: '#5dcaa5',
  warn: '#BA7517',
  warnText: '#fac775',
  danger: '#C63527',
  dangerText: '#f09595',
  blue: '#004EA2',
  muted: '#7A8087',
};

/**
 * 合格率着色阈值（按工序分别设定，单位：比率）：
 *  - 烧录 / 标定：<98.0% 红；98.0% ~ 99.0%（含 99.0%）黄；>99.0% 绿
 *  - 焊接：<95% 红；95% ~ <98% 黄；≥98% 绿
 *  - 自动装配线：<80% 红；80% ~ <90% 黄；≥90% 绿
 *  - 装配车间（灯板焊接 / 化妆镜 / 点亮老化 / 其他 / 下线测试 / 总成装配）：<95% 红；95% ~ <98% 黄；≥98% 绿
 *  - 一楼注塑：<80% 红；80% ~ <90% 黄；≥90% 绿
 *  - 一楼装配：<95% 红；95% ~ <98% 黄；≥98% 绿
 *  - 整体合格率（所有看板）、SMT装配车间：统一按 <95% 红；95% ~ <98% 黄；≥98% 绿
 * 边界说明：按「低于 X 为红」的字面口径，恰好等于 X 时归入黄色区间（即 >= X）；
 * 绿色边界同理按字面处理——烧录/标定写的是「大于 99.0% 为绿」，故 99.0% 本身仍算黄（greenStrict）。
 */
const PASS_RULES: Record<string, { red: number; green: number; greenStrict?: boolean }> = {
  // 整体完成率卡下的合格率：跨多工序，统一用 95/98 这一档
  overall: { red: 0.95, green: 0.98 },
  // 烧录 / 标定：98.0% 红、98.0%~99.0% 黄、>99.0% 绿（99.0% 本身归黄）
  burn: { red: 0.98, green: 0.99, greenStrict: true },
  cal: { red: 0.98, green: 0.99, greenStrict: true },
  weld: { red: 0.95, green: 0.98 },
  auto: { red: 0.8, green: 0.9 },
  hj: { red: 0.95, green: 0.98 },
  hzj: { red: 0.95, green: 0.98 },
  dhlh: { red: 0.95, green: 0.98 },
  qt: { red: 0.95, green: 0.98 },
  xxcs: { red: 0.95, green: 0.98 },
  zp: { red: 0.95, green: 0.98 },
  // 一楼注塑按注塑车间的口径：<80% 红、80%~<90% 黄、>=90% 绿（其余工序一律 95/98）
  zs1: { red: 0.8, green: 0.9 },
  zs2: { red: 0.95, green: 0.98 },
  // 车间级汇总卡：优先按用户指定口径着色。
  // SMT装配车间按 95/98（含焊接 0.95/0.98 与自动装配线 0.80/0.90，用户指定统一用 95/98）；
  // 装配车间（0.95/0.98）统一；
  // 烧录&标定车间只有烧录+标定两个成员、两者阈值一致，故沿用 98/99（含严格上界）；
  // 注塑车间含一楼注塑（0.80/0.90）与一楼装配（0.95/0.98），两套规则无法合并 → 仍为中性灰。
  assembly: { red: 0.95, green: 0.98 },
  zpcj: { red: 0.95, green: 0.98 },
  burncal: { red: 0.98, green: 0.99, greenStrict: true },
};

/**
 * 指标卡排序规则：
 *  - 「计划 / 完成」「整体完成率」两张固定前置卡永远排最左，不参与排序；
 *  - 车间级汇总卡一段、工序卡一段，段内各自按完成率升序（低在前，问题优先暴露），
 *    与工位卡片「组内按完成率升序」的口径一致；完成率相同则保持后端下发顺序。
 * 因此每次刷新（60 秒）卡片位置都可能变化，这是预期行为。
 */

const EPS = 1e-6;

/** 合格率文字颜色；无规则（如跨两套阈值的车间卡）或无可判定产出时为中性灰 */
function passColor(
  rate: number | null,
  craft: string,
  rules: Record<string, { red: number; green: number; greenStrict?: boolean }> = PASS_RULES,
): string {
  if (rate === null) return COLORS.muted;
  const rule = rules[craft];
  if (!rule) return COLORS.muted;
  if (rate < rule.red - EPS) return COLORS.danger;
  if (rate < rule.green - EPS) return COLORS.warn;
  // 严格边界：用户表述为「大于 X 为绿」时，恰好等于 X 仍归黄（目前仅烧录 / 标定）
  if (rule.greenStrict && rate <= rule.green + EPS) return COLORS.warn;
  return COLORS.ok;
}

function statusColor(status: string): [string, string] {
  if (status === 'danger') return [COLORS.danger, COLORS.dangerText];
  if (status === 'warn') return [COLORS.warn, COLORS.warnText];
  return [COLORS.ok, COLORS.okText];
}

const fmt = (n: number) => n.toLocaleString('en-US');
/** 停机时长（分钟）：结束时间 - 停机时间；无结束时间时不计入 */
function downMinutes(r: { startAt: string; endAt: string }): number | null {
  if (!r.startAt || !r.endAt) return null;
  const ms = (t: string) => new Date(t.replace(' ', 'T') + '+08:00').getTime();
  const diff = ms(r.endAt) - ms(r.startAt);
  return Number.isFinite(diff) && diff >= 0 ? Math.round(diff / 60000) : null;
}

/** 停机时间展示格式：MM/DD hh:mm */
const fmtDownTime = (t?: string) => {
  if (!t) return '';
  const m = String(t).replace('T', ' ').match(/^(\d{4})-(\d{2})-(\d{2})[ ](\d{2}):(\d{2})/);
  return m ? `${m[2]}/${m[3]} ${m[4]}:${m[5]}` : String(t);
};
const pct = (r: number) => (r * 100).toFixed(1);
/** 合格率：null（完成数为 0）显示「—」；统一保留 2 位小数，便于分辨 98.99% / 99.00% / 99.01% 这类窄带边界 */
const pass = (r: number | null) => (r === null ? '—' : `${(r * 100).toFixed(2)}%`);

/** 单条工单合格率 = 1 - 可疑品数 / 完成数，口径与工位级一致 */
function orderPassRate(o: { done: number; suspect: number }): number | null {
  if (!o.done || o.done <= 0) return null;
  return Math.max(0, Math.min(1, 1 - o.suspect / o.done));
}

function orderStatusColor(status: string): string {
  if (status === '已完成') return COLORS.ok;
  if (status === '在加工') return COLORS.blue;
  if (status === '已发布') return COLORS.warn;
  return '#7A8087';
}

function StationCard({
  s,
  rules,
  onClick,
}: {
  s: Station;
  rules: Record<string, { red: number; green: number; greenStrict?: boolean }>;
  onClick: (e: React.MouseEvent, s: Station) => void;
}) {
  const [bar, text] = statusColor(s.status);
  const ownerText = formatOwnerTag(s.ownerTag);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLSpanElement | null>(null);
  const leaderRef = useRef<HTMLDivElement | null>(null);
  // 负责人一行放不下（含班组长占位）时，改为"负责人独占整行 + 班组长另起一行靠右"
  const [stacked, setStacked] = useState(false);
  useLayoutEffect(() => {
    const measure = () => {
      const row = rowRef.current;
      const probe = measureRef.current;
      if (!row || !probe) return;
      const leaderW = leaderRef.current ? leaderRef.current.offsetWidth + 8 : 0;
      const avail = row.clientWidth - leaderW;
      setStacked(probe.offsetWidth > avail);
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (rowRef.current) ro.observe(rowRef.current);
    return () => ro.disconnect();
  }, [ownerText, s.leader]);

  return (
    <div className="yf-card" onClick={(e) => onClick(e, s)}>
      {s.down && (
        <div className="yf-down-block">
          {/* 停机状态：靠左「停机」+ 靠右停机时间（与完成率同字号、红色） */}
          <div className="yf-down-row">
            <span className="yf-down-tag">{s.downNew ? 'New! · 停机' : '停机'}</span>
            {s.downSince && <span className="yf-down-time">{fmtDownTime(s.downSince)}</span>}
          </div>
          {/* 停机原因：字号与产线名称一致，可多行 */}
          <div className="yf-down-reason">
            {s.downType ? `${s.downType} · ${s.downReason || '未填写原因'}` : s.downReason || '未填写原因'}
          </div>
        </div>
      )}
      <div className="yf-card-head">
        <div className="yf-card-id">
          <div className="yf-codes">
            {s.station}·{s.line}
            {s.lineLevel ? `·${s.lineLevel}` : ''}
          </div>
          <div className="yf-desc">{s.desc}</div>
        </div>
        <div className="yf-card-right">
          {s.handover ? (
            <div className="yf-card-rate yf-card-rate--handover">延班生产中</div>
          ) : (
            <div className="yf-card-rate" style={{ color: text }}>{pct(s.rate)}%</div>
          )}
          {!s.handover && !!s.overrunMs && <div className="yf-card-overrun">存在延班</div>}
          {!s.handover && !!s.downRecoveredMin && (
            <div className="yf-card-overrun">停机 {s.downRecoveredMin} 分钟</div>
          )}
        </div>
      </div>
      {s.handover ? (
        // 延班卡：右上角位置被「延班生产中」占用，完成率挪到进度条同一行靠右，进度条让出这段宽度
        <div className="yf-track-row">
          <div className="yf-track-bar">
            <div className="yf-fill" style={{ width: `${Math.min(100, Math.max(0, s.rate * 100))}%`, background: bar }} />
          </div>
          <span className="yf-track-rate" style={{ color: text }}>{pct(s.rate)}%</span>
        </div>
      ) : (
        <div className="yf-track-bar">
          <div className="yf-fill" style={{ width: `${Math.min(100, Math.max(0, s.rate * 100))}%`, background: bar }} />
        </div>
      )}
      <div className="yf-card-foot">
        <span>工单 {fmt(s.plan)}</span>
        <span>完成 {fmt(s.done)}</span>
        <span style={{ color: passColor(s.passRate, s.craft, rules) }}>合格率 {pass(s.passRate)}</span>
      </div>
      {/* 卡片最底部靠左：项目：负责人（多项目用 | 分隔）；无命中时整行不渲染 */}
      {(ownerText || s.leader) && (
        <div className={`yf-card-owner-row${stacked ? ' is-stacked' : ''}`} ref={rowRef}>
          {ownerText ? (
            <div className="yf-card-owner" title={ownerText}>
              {ownerText}
            </div>
          ) : (
            <span />
          )}
          {s.leader && (
            <div className="yf-card-leader" title={`班组长：${s.leader}`} ref={leaderRef}>
              班组长：{s.leader}
            </div>
          )}
          {/* 隐藏量尺：用同名文本测"单行不换行"时的宽度，判断是否需要独占整行 */}
          <span className="yf-owner-probe" ref={measureRef} aria-hidden="true">
            {ownerText}
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * 负责人标签：按人聚合同一项目 → "NA6 / NA5：张政"，不同人之间仍用 " | " 分隔。
 * 例：[{NA6,张政},{NA5,张政},{NA6,李四}] → "NA6 / NA5：张政 | NA6：李四"
 */
function formatOwnerTag(ownerTag: { project: string; owner: string }[] | undefined): string {
  if (!ownerTag || ownerTag.length === 0) return '';
  const byOwner = new Map<string, string[]>();
  ownerTag.forEach((o) => {
    const owner = String(o?.owner ?? '').trim();
    const project = String(o?.project ?? '').trim();
    if (!owner) return;
    const list = byOwner.get(owner) ?? [];
    if (project && !list.includes(project)) list.push(project);
    byOwner.set(owner, list);
  });
  return [...byOwner.entries()]
    .map(([owner, projects]) => (projects.length ? `${projects.join(' / ')}：${owner}` : owner))
    .join(' | ');
}

/** 指标卡：左侧色条统一用品牌原色（不做分级淡化） */
function Metric({
  label,
  value,
  color,
  size,
  sub,
  subColor,
}: {
  label: string;
  value: React.ReactNode;
  color?: string;
  size?: number;
  sub?: string;
  subColor?: string;
}) {
  return (
    <div className="yf-metric">
      <div className="yf-metric-label">{label}</div>
      <div
        className="yf-metric-value"
        style={color || size ? { ...(color ? { color } : {}), ...(size ? { fontSize: size } : {}) } : undefined}
      >
        {value}
      </div>
      {sub && <div className="yf-metric-sub" style={subColor ? { color: subColor } : undefined}>{sub}</div>}
    </div>
  );
}

type BoardFilter = 'down' | 'handover' | 'pass';
export default function DashboardPage({
  board = 'all',
  filter,
}: {
  board?: BoardKey;
  /** 专题看板：down=异常停机（只显示停机工位）；handover=延班生产（只显示延班工位） */
  filter?: BoardFilter;
}) {
  const currentMenu =
    SUBTITLE_MENU.find(
      (m) => (m.match.board ?? 'all') === board && (m.match.filter ?? undefined) === filter,
    ) ?? { label: '银河路工厂', path: '/', match: { board: 'all' } };
  const downOnly = filter === 'down';
  const handoverOnly = filter === 'handover';
  const passOnly = filter === 'pass';
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<Station | null>(null);
  // 视口宽度：手机端指标卡改为横向滚动，避免被挤成一字一行
  const navigate = useNavigate();
  // 副标题下拉菜单开关
  const [menuOpen, setMenuOpen] = useState(false);
  // 全厂停机/延班数量：菜单里"有才显示"的依据（非 all 看板时单独取一次 all）
  const [menuStats, setMenuStats] = useState<{ down: number; han: number; pass: number } | null>(null);
  const submenuRef = useRef<HTMLDivElement | null>(null);
  // 点击副标题背景框以外的任何位置，菜单收起
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      const box = submenuRef.current;
      if (box && !box.contains(e.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [menuOpen]);
  const [__vw, setVw] = useState(() => (typeof window === 'undefined' ? 1440 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setVw(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // 只有内容溢出、进入自动循环滚动时才渲染第二份内容
  const [overflowing, setOverflowing] = useState(false);
  // 用户正在手动滚动（含停止后 15 秒静默期）：此期间不渲染第二份内容，避免手动滚动看到重复卡片
  const [autoPaused, setAutoPaused] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollPausedRef = useRef(false);
  const resumeTimerRef = useRef(0);

  const meta = BOARDS.find((b) => b.key === board) || BOARDS[0];

  const load = async () => {
    try {
      const d = await fetchDashboard(board);
      setData(d);
      setError('');
    } catch (e: any) {
      setError(e?.message || '数据获取失败');
    }
  };

  useEffect(() => {
    // 切换看板时先清空，避免上一块看板的数据残留
    setData(null);
    setDetail(null);
    load();
    const timer = setInterval(load, 20000); // 每 20 秒取一次（服务端缓存 60 秒：MES 60 秒/次；停机数据 15 秒独立刷新）
    return () => clearInterval(timer);
  }, [board]);

  // 浏览器标签页标题：首页保持「计划完成率看板」，分工艺看板带后缀便于区分多标签
  useEffect(() => {
    document.title = currentMenu.label ? `计划完成率看板 · ${currentMenu.label}` : '计划完成率看板';
  }, [currentMenu.label]);

  // 布局判定：内容放得下时贴顶撑满并隐藏第二份；放不下时才进入可滚动模式（两份内容首尾相接）
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const content = contentRef.current;
    if (!stage || !content) return;

    let raf = 0;
    const adjust = () => {
      // 先撤销上一轮状态：即使本次测量失败，也不会把克隆副本/滚动状态残留下来
      stage.classList.remove('yf-fit', 'yf-marquee');
      const sh = stage.clientHeight;
      if (!sh) {
        // 布局尚未就绪，下一帧重试
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(adjust);
        return;
      }
      const h = content.offsetHeight;
      if (h <= sh + 2) {
        setOverflowing(false);
        stage.classList.add('yf-fit');
        stage.scrollTop = 0;
      } else {
        setOverflowing(true);
        stage.classList.add('yf-marquee');
        // 数据刷新后保持视觉位置，避免跳回开头
        if (stage.scrollTop >= h) stage.scrollTop = stage.scrollTop % h;
      }
    };

    adjust();
    const ro = new ResizeObserver(adjust);
    ro.observe(stage);
    window.addEventListener('resize', adjust);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', adjust);
    };
  }, [data, board]);

  // 恢复自动滚动时第二份内容刚被挂回来：若滚动位置已越过一份内容高度，先折回，避免看起来跳了一下
  useEffect(() => {
    if (autoPaused) return;
    const stage = stageRef.current;
    const content = contentRef.current;
    if (!stage || !content) return;
    const h = content.offsetHeight;
    if (h > 0 && stage.scrollTop >= h) stage.scrollTop = stage.scrollTop % h;
  }, [autoPaused]);

  // 自动循环滚动：直接驱动原生 scrollTop，用户手动滑动天然优先
  useEffect(() => {
    const stage = stageRef.current;
    const content = contentRef.current;
    if (!stage || !content) return;

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(64, now - last);
      last = now;
      if (stage.classList.contains('yf-marquee') && !scrollPausedRef.current) {
        const h = content.offsetHeight;
        if (h > 0) {
          let next = stage.scrollTop + (AUTO_SCROLL_SPEED * dt) / 1000;
          if (next >= h) next -= h; // 第二份与第一份相同，回跳不可见
          stage.scrollTop = next;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // 用户一操作就暂停自动滚动，并撤掉第二份内容（此时是普通列表，滚到底就结束）；
  // 停止操作 15 秒后恢复自动滚动，同时把第二份内容加回来继续无缝循环。
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const pause = () => {
      scrollPausedRef.current = true;
      // 若此刻已滚到第二份内容里，先折回第一份（两份内容一致，画面不变），
      // 这样下面撤掉第二份时不会出现位置跳动。
      const content = contentRef.current;
      const h = content?.offsetHeight || 0;
      if (h > 0 && stage.scrollTop >= h) stage.scrollTop = stage.scrollTop % h;
      // React 对相同状态会跳过重渲染，重复触发无额外开销
      setAutoPaused(true);
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = window.setTimeout(() => {
        scrollPausedRef.current = false;
        setAutoPaused(false);
      }, RESUME_DELAY);
    };
    const events: (keyof HTMLElementEventMap)[] = ['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown'];
    events.forEach((ev) => stage.addEventListener(ev, pause, { passive: true }));
    return () => {
      events.forEach((ev) => stage.removeEventListener(ev, pause));
      window.clearTimeout(resumeTimerRef.current);
    };
  }, []);

  // 工单详情浮层：打开后 6 秒自动关闭（大屏无人操作时不会一直挡着卡片）
  useEffect(() => {
    if (!detail) return;
    const timer = window.setTimeout(() => setDetail(null), DETAIL_AUTO_CLOSE);
    return () => window.clearTimeout(timer);
  }, [detail]);

  const openDetail = (e: React.MouseEvent, s: Station) => {
    e.stopPropagation();
    setDetail(s);
  };

  const overallColor = data ? statusColor(data.overall.status)[1] : undefined;
  // 合格率阈值随配置下发；配置未下发时回退到内置规则
  const rules = data?.rules && Object.keys(data.rules).length > 0 ? data.rules : PASS_RULES;
  // 明细浮层的「负责人」列：整份明细里只要有任意一条命中就整列显示，否则整列不渲染
  const hasOwner = !!detail && detail.orders.some((o) => !!o.owner);
  const rawGroups = data?.groups || [];
  useEffect(() => {
    const count = (gs: any[]) => {
      const all = gs.flatMap((g) => g.stations || []);
      const passN = gs.flatMap((g: any) =>
        (g.stations || []).filter((x: any) => x.passRate != null && passColor(x.passRate, g.key, rules) !== COLORS.ok),
      ).length;
      return {
        down: all.filter((x: any) => x.down).length,
        han: all.filter((x: any) => x.handover).length,
        pass: passN,
      };
    };
    if (board === 'all') {
      if (data) setMenuStats(count(data.groups || []));
      return;
    }
    let alive = true;
    fetchDashboard('all')
      .then((d) => {
        if (alive) setMenuStats(count(d.groups || []));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [board, data]);
  // 专题看板：在原有分组内过滤，分组名称与顺序保持不变
  const groups = filter
    ? rawGroups
        .map((g) => ({
          ...g,
          stations: (g.stations || []).filter((x) => {
            if (downOnly) return !!x.down;
            if (handoverOnly) return !!x.handover;
            // 合格率异常：黄或红（非绿）
            if (passOnly) return x.passRate != null && passColor(x.passRate, g.key, rules) !== COLORS.ok;
            return true;
          }),
        }))
        .filter((g) => g.stations.length > 0)
    : rawGroups;
  // 仅在「合格率异常」看板：组内按合格率升序（低合格率在前，缺失值垫底）
  if (passOnly) {
    groups.forEach((g) => {
      g.stations.sort((a, b) => {
        const ra = a.passRate == null ? Number.POSITIVE_INFINITY : a.passRate;
        const rb = b.passRate == null ? Number.POSITIVE_INFINITY : b.passRate;
        return ra - rb;
      });
    });
  }
  const filterCount = filter ? groups.reduce((n, g) => n + g.stations.length, 0) : 0;
  const sections = data?.sections || [];
  // 指标卡数量 = 计划/完成 + 整体 + 各工序分组 + 车间汇总
  const metricTotal = Math.max(1, groups.length + sections.length + 2);
  // 首页（带车间卡）固定 6 列：第一行正好排「计划/完成 + 整体完成率 + 4 个车间」，
  // 工序卡随后每行 6 张，标签不会被挤到省略号；
  // 分车间看板没有车间卡，沿用原来的折行规则（装配车间 8 张 → 每行 4 张）
  // 有车间卡时优先凑满一行：总数 ≤6 就按实际张数铺满（避免右侧留空），否则固定 6 列
  const baseCols =
    sections.length > 0
      ? metricTotal <= 6
        ? metricTotal
        : 6
      : metricTotal <= 6
        ? metricTotal
        : Math.ceil(metricTotal / 2);
  // 窄屏封顶列数：≤560 走横向滚动（见 render），560~900 最多 3 列
  const __isPhone = __vw <= 560;
  const metricCols = Math.max(1, Math.min(baseCols, __vw <= 900 ? 3 : 12));
  // 5 列以上收紧字号，避免「计划 / 完成」这类长数字挤压换行
  const dense = metricCols >= 5 && !__isPhone;

  // 指标卡节点：固定前置卡（计划/完成、整体）→ 车间卡（按完成率升序）→ 工序卡（按完成率升序）
  // 注意：只对指标卡排序，不动下方滚动区里分组与工位卡片的顺序
  const sortedSections = [...sections].sort((a, b) => a.rate - b.rate);
  const sortedGroups = [...groups].sort((a, b) => a.rate - b.rate);
  const metricNodes: React.ReactNode[] = [];
  if (data) {
    sortedSections.forEach((s) => {
      metricNodes.push(
        <Metric
          key={`s-${s.key}`}
          label={`${s.label}完成率`}
          value={`${pct(s.rate)}%`}
          color={statusColor(s.status)[1]}
          size={dense ? 24 : undefined}
          sub={`合格率 ${pass(s.passRate)}`}
          subColor={passColor(s.passRate, s.key, rules)}
        />,
      );
    });
    sortedGroups.forEach((g) => {
      metricNodes.push(
        <Metric
          key={`g-${g.key}`}
          label={`${g.label}完成率`}
          value={`${pct(g.rate)}%`}
          color={statusColor(g.status)[1]}
          size={dense ? 24 : undefined}
          sub={`合格率 ${pass(g.passRate)}`}
          subColor={passColor(g.passRate, g.key, rules)}
        />,
      );
    });
  }

  const groupNodes = data ? (
    <>
      {groups.map((g) => (
        <div className="yf-group" key={g.key}>
          <div className="yf-group-title">{g.label}</div>
          <div className="yf-grid">
            {g.stations.map((s) => <StationCard key={s.station} s={s} rules={rules} onClick={openDetail} />)}
          </div>
        </div>
      ))}
    </>
  ) : null;

  return (
    <div className="yf-page" onClick={() => setDetail(null)}>
      {/* 背景纹样用 <img> 而不是 CSS background-image：
          线上 CSS 由 CDN 域名加载，CSS 里的 /spark/... 绝对路径会被解析到 CDN 域名下导致 404；
          <img src> 以页面域名解析，才能拿到存储对象。 */}
      <div className="yf-bg" aria-hidden="true">
        <img src={PATTERN} alt="" />
      </div>
      <div className="yf-top">
        <div className="yf-header">
          <div className="yf-logo"><img src={LOGO} alt="延锋" /></div>
          <div className="yf-title">
            <div className="yf-t1">计划完成率看板</div>
            <div className="yf-t2-wrap" ref={submenuRef}>
              <button
                type="button"
                className="yf-t2 yf-t2-btn"
                aria-haspopup="listbox"
                aria-expanded={menuOpen}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((v) => !v);
                }}
              >
                {currentMenu.label}
              </button>
              {menuOpen && (
                <div className="yf-submenu" role="listbox">
                  {SUBTITLE_MENU.filter((item) => {
                    // 当前正在看的副标题不出现在菜单里
                    if (item.label === currentMenu.label) return false;
                    // 没有停机 / 没有延班时，隐藏对应副标题
                    if (item.label === '异常停机') return menuStats ? menuStats.down > 0 : true;
                    if (item.label === '延班生产') return menuStats ? menuStats.han > 0 : true;
                    if (item.label === '合格率异常') return menuStats ? menuStats.pass > 0 : true;
                    return true;
                  }).map((item) => (
                    <button
                      type="button"
                      key={item.path}
                      role="option"
                      aria-selected={item.label === currentMenu.label}
                      className={`yf-submenu-item${item.label === currentMenu.label ? ' is-active' : ''}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setMenuOpen(false);
                        navigate(item.path);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="yf-meta">
            <div className="yf-d">{data ? `${data.dateText} ${data.shift}` : '加载中…'}</div>
            <div className="yf-f">{data ? `获取数据 ${data.fetchTime}${data.stale ? '（MES 暂未响应，显示上次数据）' : ''}` : ''}</div>
          </div>
        </div>
        {!filter && (
        <div
          className={`yf-metrics${dense ? ' is-dense' : ''}${__isPhone ? ' is-scroll' : ''}`}
          style={
            __isPhone
              ? { gridTemplateColumns: 'none', gridAutoFlow: 'column', gridAutoColumns: '168px' }
              : { gridTemplateColumns: `repeat(${metricCols}, 1fr)` }
          }
        >
          <Metric
            label="计划 / 完成"
            value={
              data ? (
                <>
                  <span className="yf-metric-slash">{fmt(data.overall.plan)} /</span> {fmt(data.overall.done)}
                </>
              ) : (
                '—'
              )
            }
            size={dense ? 17 : 22}
          />
          <Metric
            label="整体完成率"
            value={data ? `${pct(data.overall.rate)}%` : '—'}
            color={overallColor}
            size={dense ? 24 : undefined}
            sub={data ? `合格率 ${pass(data.overall.passRate)}` : undefined}
            subColor={data ? passColor(data.overall.passRate, 'overall', rules) : undefined}
          />
          {metricNodes}
        </div>
        )}
      </div>

      <div className="yf-stage-wrap">
        <div className="yf-stage" ref={stageRef} tabIndex={0}>
          <div className="yf-track">
          <div className="yf-content" ref={contentRef}>
            {error && <div className="yf-error">MES 数据获取失败：{error}（60 秒后自动重试）</div>}
            {!data && !error && <div className="yf-error">正在从 MES 获取当班工单数据…</div>}
            {data && groups.length === 0 && (
              <div className="yf-error">
                {downOnly
                  ? data.lineStatus && data.lineStatus.source === 'none'
                    ? '未连接到停机数据源（请检查 FEISHU_APP_ID / FEISHU_APP_SECRET 环境变量）'
                    : '当前没有停机工位'
                  : handoverOnly
                    ? '当前没有延班生产工位'
                    : '当班暂无计入的工单'}
              </div>
            )}
            {groupNodes}
          </div>
          {/* 第二份内容只在自动滚动时渲染：手动滚动期间不生成，避免看到重复卡片 */}
          {overflowing && !autoPaused && (
            <div className="yf-content yf-clone" aria-hidden="true">
              {groupNodes}
            </div>
          )}
        </div>
        </div>

        {detail && (
          <div className="yf-detail" onClick={(e) => e.stopPropagation()}>
            {/* 工单详情（原有内容） */}
            <div className="yf-detail-head">
              <div className="yf-detail-title">
                {detail.station}·{detail.line}·{detail.desc}
                {detail.lineLevel && <>·{detail.lineLevel}</>}
                {detail.leader && <>·{detail.leader}</>}
              </div>
              <div className="yf-detail-summary">
                工单 {fmt(detail.plan)}　完成 {fmt(detail.done)}　完成率 {pct(detail.rate)}%
                　可疑品 {fmt(detail.suspect)}　合格率{' '}
                <span style={{ color: passColor(detail.passRate, detail.craft, rules) }}>{pass(detail.passRate)}</span>
              </div>
            </div>
            {/* 表格单独承载横向滚动：手机端只滚动表格，标题与汇总保持不动 */}
            <div className="yf-detail-scroll">
            <table className={`yf-detail-table${hasOwner ? ' has-owner' : ''}`}>
              <thead>
                <tr>
                  {__isPhone ? (
                    <>
                      <th>零件号</th>
                      <th>零件描述</th>
                      <th>工单号</th>
                    </>
                  ) : (
                    <>
                      <th>工单号</th>
                      <th>零件号</th>
                      <th>零件描述</th>
                    </>
                  )}
                  <th className="num">计划</th>
                  <th className="num">完成</th>
                  <th className="num">可疑</th>
                  <th className="num">完成率</th>
                  <th className="num">合格率</th>
                  <th>状态</th>
                  {/* 动态表头：本浮层只要有任意一条工单命中负责人，才显示该列 */}
                  {hasOwner && <th>负责人</th>}
                </tr>
              </thead>
              <tbody>
                {detail.orders.map((o) => (
                  <tr key={o.no}>
                    {__isPhone ? (
                      <>
                        <td className="part">{o.part}</td>
                        <td className="desc" title={o.desc}>{o.desc}</td>
                        <td className="no">{o.no}</td>
                      </>
                    ) : (
                      <>
                        <td className="no">{o.no}</td>
                        <td className="part">{o.part}</td>
                        <td className="desc" title={o.desc}>{o.desc}</td>
                      </>
                    )}
                    <td className="num">{fmt(o.plan)}</td>
                    <td className="num">{fmt(o.done)}</td>
                    <td className="num">{fmt(o.suspect)}</td>
                    <td className="num">{o.plan > 0 ? `${pct(o.done / o.plan)}%` : '—'}</td>
                    <td className="num" style={{ color: passColor(orderPassRate(o), detail.craft, rules) }}>
                      {pass(orderPassRate(o))}
                    </td>
                    <td style={{ color: orderStatusColor(o.status) }}>{o.status}</td>
                    {hasOwner && (
                      <td className="owner" title={o.owner ? `${o.project}：${o.owner}` : ''}>
                        {o.owner || '—'}
                      </td>
                    )}
                  </tr>
                ))}
                {detail.orders.length === 0 && (
                  <tr><td colSpan={hasOwner ? 10 : 9} className="empty">当班暂无计入的工单</td></tr>
                )}
              </tbody>
            </table>
            </div>
            <div className="yf-detail-note">
              工单明细口径：当班计划开始时间，状态为已发布 / 在加工 / 已完成。
              {detail.orderTotal > detail.orders.length ? ` 当班共 ${detail.orderTotal} 条，仅显示前 ${detail.orders.length} 条。` : ''}
            </div>
        {detail && detail.downRecords && detail.downRecords.length > 0 && (
          <>
            <div className="yf-detail-section-title">停机详细</div>
            <div className="yf-detail-scroll">
              <table className="yf-detail-table yf-down-detail-table">
                <thead>
                  <tr>
                    <th>序号</th>
                    <th>停机原因</th>
                    <th>停机时长</th>
                    <th>停机时间</th>
                    <th>恢复时间</th>
                    <th>影响人数</th>
                    <th>上报人</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.downRecords.map((r, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td title={r.reason}>{r.reason || '—'}</td>
                      <td>{downMinutes(r) ?? '—'}</td>
                      <td>{r.startAt || '—'}</td>
                      <td>{r.endAt || '—'}</td>
                      <td className="num">{r.impact || '—'}</td>
                      <td>{r.reporter || '—'}</td>
                    </tr>
                  ))}
                  <tr className="yf-down-total">
                    <td />
                    <td>合计</td>
                    <td>{detail.downRecords.reduce((sum, r) => sum + (downMinutes(r) ?? 0), 0)}</td>
                    <td /><td /><td />
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="yf-detail-note">停机明细口径：同一产线当班停线记录，来源「产线状态上报」。</div>
          </>
        )}
          </div>
        )}
      </div>

      <div className="yf-footer">
        <span>EXPERIENCE IN MOTION™</span>
        <span>OPERATION EXCELLENCE</span>
      </div>
    </div>
  );
}
