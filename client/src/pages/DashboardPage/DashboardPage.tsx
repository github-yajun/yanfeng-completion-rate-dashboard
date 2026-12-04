import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  fetchDashboard,
  type BoardKey,
  type DashboardData,
  type Section,
  type Station,
  type StationGroup,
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
 *  - 烧录 / 标定：<99% 红；99% ~ <100% 黄；=100% 绿
 *  - 焊接：<95% 红；95% ~ <98% 黄；≥98% 绿
 *  - 自动装配线：<80% 红；80% ~ <90% 黄；≥90% 绿
 *  - 装配车间（灯板焊接 / 化妆镜 / 点亮老化 / 其他 / 下线测试 / 总成装配）：<95% 红；95% ~ <98% 黄；≥98% 绿
 *  - 一楼注塑：<80% 红；80% ~ <90% 黄；≥90% 绿
 *  - 一楼装配：<95% 红；95% ~ <98% 黄；≥98% 绿
 * 边界说明：按「低于 X 为红」的字面口径，恰好等于 X 时归入黄色区间（即 >= X）。
 */
const PASS_RULES: Record<string, { red: number; green: number }> = {
  burn: { red: 0.99, green: 1.0 },
  cal: { red: 0.99, green: 1.0 },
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
  // 车间级汇总卡：只有「车间内各工序规则一致」时才能给一个统一阈值着色。
  // 装配车间（0.95/0.98）、烧录&标定（0.99/1.0）各自统一；
  // 注塑车间含一楼注塑（0.80/0.90）与一楼装配（0.95/0.98）、
  // SMT 装配车间含焊接（0.95/0.98）与自动装配线（0.80/0.90），两套规则无法合并，
  // 故意不给规则 → 中性灰，仅完成率仍按健康度着色。
  zpcj: { red: 0.95, green: 0.98 },
  burncal: { red: 0.99, green: 1.0 },
};

/**
 * 首页指标卡顺序（用户指定）：
 * 计划/完成 → 整体完成率 → 装配车间 → 注塑车间 → SMT装配车间 → 烧录&标定车间 → 各工序。
 * 工序部分按「装配车间 5 个 → 注塑车间 2 个 → 自动装配线/焊接 → 标定/烧录」排列，
 * 未列入的工序分组（如「其他」）按后端顺序补在末尾，保证不漏卡。
 * 数量上正好 18 张：前 6 张为车间级，后 12 张为工序级，按 6 列铺 3 行时第一行整齐排满车间级。
 */
const METRIC_ORDER: { kind: 'section' | 'group'; key: string }[] = [
  { kind: 'section', key: 'zpcj' },
  { kind: 'section', key: 'zscj' },
  { kind: 'section', key: 'assembly' },
  { kind: 'section', key: 'burncal' },
  { kind: 'group', key: 'hzj' },
  { kind: 'group', key: 'dhlh' },
  { kind: 'group', key: 'xxcs' },
  { kind: 'group', key: 'zp' },
  { kind: 'group', key: 'hj' },
  { kind: 'group', key: 'zs2' },
  { kind: 'group', key: 'zs1' },
  { kind: 'group', key: 'auto' },
  { kind: 'group', key: 'weld' },
  { kind: 'group', key: 'cal' },
  { kind: 'group', key: 'burn' },
];

const EPS = 1e-6;

/** 合格率文字颜色；无规则（如整体合格率跨多工序）或无可判定产出时为中性灰 */
function passColor(rate: number | null, craft: string): string {
  if (rate === null) return COLORS.muted;
  const rule = PASS_RULES[craft];
  if (!rule) return COLORS.muted;
  if (rate < rule.red - EPS) return COLORS.danger;
  if (rate < rule.green - EPS) return COLORS.warn;
  return COLORS.ok;
}

function statusColor(status: string): [string, string] {
  if (status === 'danger') return [COLORS.danger, COLORS.dangerText];
  if (status === 'warn') return [COLORS.warn, COLORS.warnText];
  return [COLORS.ok, COLORS.okText];
}

const fmt = (n: number) => n.toLocaleString('en-US');
const pct = (r: number) => (r * 100).toFixed(1);
/** 合格率：null（完成数为 0）显示「—」 */
const pass = (r: number | null) => (r === null ? '—' : `${pct(r)}%`);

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

function StationCard({ s, onClick }: { s: Station; onClick: (e: React.MouseEvent, s: Station) => void }) {
  const [bar, text] = statusColor(s.status);
  return (
    <div className="yf-card" onClick={(e) => onClick(e, s)}>
      <div className="yf-card-head">
        <div className="yf-card-id">
          <div className="yf-codes">
            <span className="yf-station">{s.station}</span>
            <span className="yf-line">{s.line}</span>
          </div>
          <div className="yf-desc">{s.desc}</div>
        </div>
        <div className="yf-card-rate" style={{ color: text }}>{pct(s.rate)}%</div>
      </div>
      <div className="yf-track-bar">
        <div className="yf-fill" style={{ width: `${Math.min(100, Math.max(0, s.rate * 100))}%`, background: bar }} />
      </div>
      <div className="yf-card-foot">
        <span>工单 {fmt(s.plan)}</span>
        <span>完成 {fmt(s.done)}</span>
        <span style={{ color: passColor(s.passRate, s.craft) }}>合格率 {pass(s.passRate)}</span>
      </div>
    </div>
  );
}

/**
 * 指标卡左侧色条的三级品牌渐变（由深到浅，色相统一为品牌蓝 #004EA2）：
 *  1 = 品牌原色，用于「计划 / 完成」「整体完成率」两张固定卡，任何页面都不淡化；
 *  2 = 第一级淡化（55%），用于车间级汇总卡；
 *  3 = 第二级淡化（30%），用于工序卡。
 * 分页看板没有车间层，只有两级：固定卡 1 级、工序卡 2 级。
 */
type Tone = 1 | 2 | 3;

function Metric({
  label,
  value,
  color,
  size,
  sub,
  subColor,
  tone = 1,
}: {
  label: string;
  value: string;
  color?: string;
  size?: number;
  sub?: string;
  subColor?: string;
  tone?: Tone;
}) {
  return (
    <div className={`yf-metric${tone > 1 ? ` tone-${tone}` : ''}`}>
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

export default function DashboardPage({ board = 'all' }: { board?: BoardKey }) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<Station | null>(null);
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
    const timer = setInterval(load, 60000); // 每 60 秒刷新
    return () => clearInterval(timer);
  }, [board]);

  // 浏览器标签页标题：首页保持「计划完成率看板」，分工艺看板带后缀便于区分多标签
  useEffect(() => {
    document.title = meta.subtitle ? `计划完成率看板 · ${meta.subtitle}` : '计划完成率看板';
  }, [meta.subtitle]);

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
  const groups = data?.groups || [];
  const sections = data?.sections || [];
  // 指标卡数量 = 计划/完成 + 整体 + 各工序分组 + 车间汇总
  const metricTotal = Math.max(1, groups.length + sections.length + 2);
  // 首页（带车间卡）固定 6 列：第一行正好排「计划/完成 + 整体完成率 + 4 个车间」，
  // 工序卡随后每行 6 张，标签不会被挤到省略号；
  // 分车间看板没有车间卡，沿用原来的折行规则（装配车间 8 张 → 每行 4 张）
  const metricCols = sections.length > 0 ? 6 : metricTotal <= 6 ? metricTotal : Math.ceil(metricTotal / 2);
  // 5 列以上收紧字号，避免「计划 / 完成」这类长数字挤压换行
  const dense = metricCols >= 5;

  // 指标卡节点：先按 METRIC_ORDER 排，未列入的分组补在末尾
  const sectionByKey = new Map(sections.map((s) => [s.key, s]));
  const groupByKey = new Map(groups.map((g) => [g.key, g]));
  const listedGroupKeys = new Set<string>();
  const metricNodes: React.ReactNode[] = [];
  if (data) {
    // 工序卡色条：首页有车间层，工序卡取第 3 级；分页看板没有车间层，工序卡取第 2 级
    const groupTone: Tone = sections.length > 0 ? 3 : 2;
    const sectionCard = (s: Section) => (
      <Metric
        key={`s-${s.key}`}
        label={`${s.label}完成率`}
        value={`${pct(s.rate)}%`}
        color={statusColor(s.status)[1]}
        size={dense ? 24 : undefined}
        sub={`合格率 ${pass(s.passRate)}`}
        subColor={passColor(s.passRate, s.key)}
        tone={2}
      />
    );
    const groupCard = (g: StationGroup) => {
      listedGroupKeys.add(g.key);
      return (
        <Metric
          key={`g-${g.key}`}
          label={`${g.label}完成率`}
          value={`${pct(g.rate)}%`}
          color={statusColor(g.status)[1]}
          size={dense ? 24 : undefined}
          sub={`合格率 ${pass(g.passRate)}`}
          subColor={passColor(g.passRate, g.key)}
          tone={groupTone}
        />
      );
    };
    METRIC_ORDER.forEach((it) => {
      if (it.kind === 'section') {
        const s = sectionByKey.get(it.key);
        if (s) metricNodes.push(sectionCard(s));
      } else {
        const g = groupByKey.get(it.key);
        if (g) metricNodes.push(groupCard(g));
      }
    });
    // 兜底：后端下发了但顺序表里没写的分组（如「其他」）
    groups.forEach((g) => {
      if (!listedGroupKeys.has(g.key)) metricNodes.push(groupCard(g));
    });
  }

  const groupNodes = data ? (
    <>
      {groups.map((g) => (
        <div className="yf-group" key={g.key}>
          <div className="yf-group-title">{g.label}</div>
          <div className="yf-grid">
            {g.stations.map((s) => <StationCard key={s.station} s={s} onClick={openDetail} />)}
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
            {meta.subtitle && <div className="yf-t2">{meta.subtitle}</div>}
          </div>
          <div className="yf-meta">
            <div className="yf-d">{data ? `${data.dateText} ${data.shift}` : '加载中…'}</div>
            <div className="yf-f">{data ? `获取数据 ${data.fetchTime}` : ''}</div>
          </div>
        </div>
        <div
          className={`yf-metrics${dense ? ' is-dense' : ''}`}
          style={{ gridTemplateColumns: `repeat(${metricCols}, 1fr)` }}
        >
          <Metric
            label="计划 / 完成"
            value={data ? `${fmt(data.overall.plan)} / ${fmt(data.overall.done)}` : '—'}
            size={dense ? 17 : 22}
          />
          <Metric
            label="整体完成率"
            value={data ? `${pct(data.overall.rate)}%` : '—'}
            color={overallColor}
            size={dense ? 24 : undefined}
            sub={data ? `合格率 ${pass(data.overall.passRate)}` : undefined}
          />
          {metricNodes}
        </div>
      </div>

      <div className="yf-stage-wrap">
        <div className="yf-stage" ref={stageRef} tabIndex={0}>
          <div className="yf-track">
          <div className="yf-content" ref={contentRef}>
            {error && <div className="yf-error">MES 数据获取失败：{error}（60 秒后自动重试）</div>}
            {!data && !error && <div className="yf-error">正在从 MES 获取当班工单数据…</div>}
            {data && groups.length === 0 && <div className="yf-error">当班暂无计入的工单</div>}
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
            <div className="yf-detail-head">
              <div className="yf-detail-title">{detail.station} · {detail.line} · {detail.desc}</div>
              <div className="yf-detail-summary">
                工单 {fmt(detail.plan)}　完成 {fmt(detail.done)}　完成率 {pct(detail.rate)}%
                　可疑品 {fmt(detail.suspect)}　合格率{' '}
                <span style={{ color: passColor(detail.passRate, detail.craft) }}>{pass(detail.passRate)}</span>
              </div>
            </div>
            <table className="yf-detail-table">
              <thead>
                <tr>
                  <th>工单号</th>
                  <th>零件号</th>
                  <th>零件描述</th>
                  <th className="num">计划</th>
                  <th className="num">完成</th>
                  <th className="num">可疑</th>
                  <th className="num">完成率</th>
                  <th className="num">合格率</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>
                {detail.orders.map((o) => (
                  <tr key={o.no}>
                    <td>{o.no}</td>
                    <td>{o.part}</td>
                    <td className="desc" title={o.desc}>{o.desc}</td>
                    <td className="num">{fmt(o.plan)}</td>
                    <td className="num">{fmt(o.done)}</td>
                    <td className="num">{fmt(o.suspect)}</td>
                    <td className="num">{o.plan > 0 ? `${pct(o.done / o.plan)}%` : '—'}</td>
                    <td className="num" style={{ color: passColor(orderPassRate(o), detail.craft) }}>
                      {pass(orderPassRate(o))}
                    </td>
                    <td style={{ color: orderStatusColor(o.status) }}>{o.status}</td>
                  </tr>
                ))}
                {detail.orders.length === 0 && (
                  <tr><td colSpan={9} className="empty">当班暂无计入的工单</td></tr>
                )}
              </tbody>
            </table>
            <div className="yf-detail-note">
              工单明细口径：当班计划开始时间，状态为已发布 / 在加工 / 已完成。
              {detail.orderTotal > detail.orders.length ? ` 当班共 ${detail.orderTotal} 条，仅显示前 ${detail.orders.length} 条。` : ''}
            </div>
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
