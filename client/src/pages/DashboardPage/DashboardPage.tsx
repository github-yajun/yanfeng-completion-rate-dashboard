import React, { useEffect, useRef, useState } from 'react';
import { fetchDashboard, type DashboardData, type Station } from '@client/src/api/dashboard';

const LOGO = '/spark/app/app_17k6t7t412g/runtime/api/v1/storage/object/bucket_aadlcaurlichq/1883475102139603.png';
const PATTERN = '/spark/app/app_17k6t7t412g/runtime/api/v1/storage/object/bucket_aadlcaurlichq/1883475113946132.png';

const COLORS = {
  ok: '#009A44',
  okText: '#5dcaa5',
  warn: '#BA7517',
  warnText: '#fac775',
  danger: '#C63527',
  dangerText: '#f09595',
  blue: '#004EA2',
};

function statusColor(status: string): [string, string] {
  if (status === 'danger') return [COLORS.danger, COLORS.dangerText];
  if (status === 'warn') return [COLORS.warn, COLORS.warnText];
  return [COLORS.ok, COLORS.okText];
}

const fmt = (n: number) => n.toLocaleString('en-US');
const pct = (r: number) => (r * 100).toFixed(1);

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
      </div>
    </div>
  );
}

function Metric({ label, value, color, small }: { label: string; value: string; color?: string; small?: boolean }) {
  return (
    <div className="yf-metric">
      <div className="yf-metric-label">{label}</div>
      <div className="yf-metric-value" style={color ? { color } : small ? { fontSize: 22 } : undefined}>{value}</div>
    </div>
  );
}

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<Station | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const load = async () => {
    try {
      const d = await fetchDashboard();
      setData(d);
      setError('');
    } catch (e: any) {
      setError(e?.message || '数据获取失败');
    }
  };

  useEffect(() => {
    load();
    const timer = setInterval(load, 60000); // 每 60 秒刷新
    return () => clearInterval(timer);
  }, []);

  // 内容放不下时无缝循环滚动（两份内容，上移一份的高度）；放得下时贴顶排列并撑满
  useEffect(() => {
    const adjust = () => {
      const stage = stageRef.current;
      const track = trackRef.current;
      const content = contentRef.current;
      if (!stage || !track || !content) return;
      // 先恢复自然布局再测量，避免撑满后的高度影响判断
      stage.classList.remove('yf-fit');
      const h = content.offsetHeight;
      const sh = stage.clientHeight;
      if (h <= sh + 2) {
        stage.classList.add('yf-fit');
        track.style.animation = 'none';
        track.style.transform = 'none';
      } else {
        // 两份内容首尾相接，上移 50%（即一份内容高度）后无留白衔接
        const duration = Math.max(18, h / 36);
        if (track.style.animationName === 'yf-marquee') {
          // 已在滚动中：只更新时长，避免每 60 秒刷新时跳回开头
          track.style.animationDuration = `${duration}s`;
        } else {
          track.style.animation = `yf-marquee ${duration}s linear infinite`;
        }
        track.style.transform = '';
      }
    };
    adjust();
    window.addEventListener('resize', adjust);
    return () => window.removeEventListener('resize', adjust);
  }, [data]);

  const openDetail = (e: React.MouseEvent, s: Station) => {
    e.stopPropagation();
    setDetail(s);
  };

  const overallColor = data ? statusColor(data.overall.status)[1] : undefined;
  const burnStatus = data && data.base > 0 ? (data.burn.rate / data.base < 0.83 ? 'danger' : data.burn.rate / data.base <= 0.9 ? 'warn' : 'ok') : 'ok';
  const calStatus = data && data.base > 0 ? (data.cal.rate / data.base < 0.83 ? 'danger' : data.cal.rate / data.base <= 0.9 ? 'warn' : 'ok') : 'ok';

  const groups = data ? (
    <>
      {data.burnStations.length > 0 && (
        <div className="yf-group">
          <div className="yf-group-title">烧录</div>
          <div className="yf-grid">
            {data.burnStations.map((s) => <StationCard key={s.station} s={s} onClick={openDetail} />)}
          </div>
        </div>
      )}
      {data.calStations.length > 0 && (
        <div className="yf-group">
          <div className="yf-group-title">标定</div>
          <div className="yf-grid">
            {data.calStations.map((s) => <StationCard key={s.station} s={s} onClick={openDetail} />)}
          </div>
        </div>
      )}
    </>
  ) : null;

  return (
    <div className="yf-page" onClick={() => setDetail(null)}>
      <div className="yf-top">
        <div className="yf-header">
          <div className="yf-logo"><img src={LOGO} alt="延锋" /></div>
          <div className="yf-title">
            <div className="yf-t1">计划完成率看板</div>
            <div className="yf-t2">烧录 &amp; 标定</div>
          </div>
          <div className="yf-meta">
            <div className="yf-d">{data ? `${data.dateText} ${data.shift}` : '加载中…'}</div>
            <div className="yf-f">{data ? `获取数据 ${data.fetchTime}` : ''}</div>
          </div>
        </div>
        <div className="yf-metrics">
          <Metric label="整体完成率" value={data ? `${pct(data.overall.rate)}%` : '—'} color={overallColor} />
          <Metric label="烧录完成率" value={data ? `${pct(data.burn.rate)}%` : '—'} color={data ? statusColor(burnStatus)[1] : undefined} />
          <Metric label="标定完成率" value={data ? `${pct(data.cal.rate)}%` : '—'} color={data ? statusColor(calStatus)[1] : undefined} />
          <Metric label="计划 / 完成" value={data ? `${fmt(data.overall.plan)} / ${fmt(data.overall.done)}` : '—'} small />
        </div>
      </div>

      <div className="yf-stage" ref={stageRef}>
        <div className="yf-track" ref={trackRef}>
          <div className="yf-content" ref={contentRef}>
            {error && <div className="yf-error">MES 数据获取失败：{error}（60 秒后自动重试）</div>}
            {!data && !error && <div className="yf-error">正在从 MES 获取当班工单数据…</div>}
            {groups}
          </div>
          {/* 无缝循环用的第二份内容；内容放得下时由 CSS 隐藏 */}
          <div className="yf-content yf-clone" aria-hidden="true">
            {groups}
          </div>
        </div>

        {detail && (
          <div className="yf-detail" onClick={(e) => e.stopPropagation()}>
            <div className="yf-detail-head">
              <div className="yf-detail-title">{detail.station} · {detail.line} · {detail.desc}</div>
              <div className="yf-detail-summary">工单 {fmt(detail.plan)}　完成 {fmt(detail.done)}　完成率 {pct(detail.rate)}%</div>
            </div>
            <table className="yf-detail-table">
              <thead>
                <tr>
                  <th>工单号</th>
                  <th>零件号</th>
                  <th>零件描述</th>
                  <th className="num">计划</th>
                  <th className="num">完成</th>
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
                    <td style={{ color: orderStatusColor(o.status) }}>{o.status}</td>
                  </tr>
                ))}
                {detail.orders.length === 0 && (
                  <tr><td colSpan={6} className="empty">当班暂无计入的工单</td></tr>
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
