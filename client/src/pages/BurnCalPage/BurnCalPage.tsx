import React from 'react';
import DashboardPage from '../DashboardPage/DashboardPage';

/**
 * 烧录 & 标定看板页（路由 /burn-cal）
 * 与主看板共用同一套渲染与滚动逻辑，仅切换工位数据源。
 */
export default function BurnCalPage() {
  return <DashboardPage board="burncal" />;
}
