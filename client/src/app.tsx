import React from 'react';
import { Route, Routes } from 'react-router-dom';

import Layout from './components/Layout';
import NotFound from './pages/NotFound/NotFound';
import DashboardPage from './pages/DashboardPage/DashboardPage';
import BurnCalPage from './pages/BurnCalPage/BurnCalPage';
import ConfigPage from './pages/ConfigPage/ConfigPage';
import './pages/DashboardPage/dashboard.css';

/**
 * 五条访问地址（basename = /app/app_17k6t7t412g）：
 *  - /         全部工序：烧录 + 标定 + 焊接 + 自动装配线 + 装配车间 + 注塑车间（不显示副标题）
 *  - /smt-hjzp 自动装配线 & 焊接 → https://yanfeng.feishuapp.com/app/app_17k6t7t412g/smt-hjzp
 *  - /smt-slbd 烧录 & 标定      → https://yanfeng.feishuapp.com/app/app_17k6t7t412g/smt-slbd
 *  - /zpcj     装配车间         → https://yanfeng.feishuapp.com/app/app_17k6t7t412g/zpcj
 *  - /zscj     注塑车间         → https://yanfeng.feishuapp.com/app/app_17k6t7t412g/zscj
 * 副标题与工位清单均由后端看板注册表下发，路由只负责指定看板标识。
 */
const RoutesComponent = () => {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<DashboardPage board="all" />} />
        <Route path="smt-hjzp" element={<DashboardPage board="assembly" />} />
        <Route path="smt-slbd" element={<BurnCalPage />} />
        <Route path="zpcj" element={<DashboardPage board="zpcj" />} />
        <Route path="zscj" element={<DashboardPage board="zscj" />} />
        {/* 专题看板：组内过滤，分组保持不变 */}
        <Route path="yctj" element={<DashboardPage board="all" filter="down" />} />
        <Route path="ybsc" element={<DashboardPage board="all" filter="handover" />} />
        <Route path="hglyc" element={<DashboardPage board="all" filter="pass" />} />
      </Route>
      {/* 配置页不进 Dashboard 布局：整页独立，避免被看板的滚动容器裁切 */}
      <Route path="config" element={<ConfigPage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
};

export default RoutesComponent;
