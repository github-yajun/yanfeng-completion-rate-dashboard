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

  // 内容放不下时自动循环滚动；放得下时贴顶排列并按自然内容比例撑满屏幕
  useEffect(() => {
    const adjust = () => {
      const stage = stageRef.current;
      const track = trackRef.current;
      const content = contentRef.current;
      if (!stage || !track || !content) return;
      const groups = Array.from(content.querySelectorAll<HTMLElement>('.yf-group'));
      // 先恢复自然布局再测量，避免上一次撑满后的高度污染比例
      stage.classList.remove('yf-fit');
      groups.forEach((g) => { g.style.flexGrow = ''; });
      const h = content.offsetHeight;
      const sh = stage.clientHeight;
      const natural = groups.map((g) => g.getBoundingClientRect().height);
      if (h <= sh + 2) {
        stage.classList.add('yf-fit');
        groups.forEach((g, i) => {
          g.style.flexGrow = String(Math.max(1, Math.round(natural[i] || 1)));
        });
        track.style.animation = 'none';
        track.style.transform = 'none';
      } else {
        stage.style.setProperty('--shift', `-${h}px`);
        const duration = Math.max(18, h / 36);
        track.style.animation = `yf-marquee ${duration}s linear infinite`;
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
            {data && (
              <>
                <div className="yf-group">
                  <div className="yf-group-title">烧录</div>
                  <div className="yf-grid">
                    {data.burnStations.map((s) => <StationCard key={s.station} s={s} onClick={openDetail} />)}
                  </div>
                </div>
                <div className="yf-group">
                  <div className="yf-group-title">标定</div>
                  <div className="yf-grid">
                    {data.calStations.map((s) => <StationCard key={s.station} s={s} onClick={openDetail} />)}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        {detail && (
          <div className="yf-detail" onClick={(e) => e.stopPropagation()}>
            <div className="yf-detail-head">
              <div className="yf-detail-title">{detail.station} · {detail.line} · {detail.desc}</div>
              <div className="yf-detail-summary">工单 {fmt(detail.plan)}　完成 {fmt(detail.done)}　完成率 {pct(detail.rate)}%</div>
            </div>
            <div className="yf-detail-note">工位级实时汇总来自 MES 当班工单（计划开始时间口径，已发布/在加工/已完成状态）。完整工单明细请在 MES 系统按产线 {detail.line} 查询。</div>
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
