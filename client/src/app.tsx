import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';

import Layout from './components/Layout';
import NotFound from './pages/NotFound/NotFound';
import DashboardPage from './pages/DashboardPage/DashboardPage';
import BurnCalPage from './pages/BurnCalPage/BurnCalPage';
import './pages/DashboardPage/dashboard.css';

/**
 * 两块看板的固定访问地址（basename = /app/app_17k6t7t412g）：
 *  - /smt-hjzp  自动装配线 & 焊接 → https://yanfeng.feishuapp.com/app/app_17k6t7t412g/smt-hjzp
 *  - /smt-slbd  烧录 & 标定      → https://yanfeng.feishuapp.com/app/app_17k6t7t412g/smt-slbd
 * 根路径与上一版旧地址做重定向，保证已投屏/已收藏的链接不断。
 */
const RoutesComponent = () => {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Navigate to="/smt-hjzp" replace />} />
        <Route path="smt-hjzp" element={<DashboardPage board="assembly" />} />
        <Route path="smt-slbd" element={<BurnCalPage />} />
        {/* 兼容上一版旧地址 */}
        <Route path="burn-cal" element={<Navigate to="/smt-slbd" replace />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
};

export default RoutesComponent;
