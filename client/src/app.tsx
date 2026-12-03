import React from 'react';
import { Route, Routes } from 'react-router-dom';

import Layout from './components/Layout';
import NotFound from './pages/NotFound/NotFound';
import DashboardPage from './pages/DashboardPage/DashboardPage';
import BurnCalPage from './pages/BurnCalPage/BurnCalPage';
import './pages/DashboardPage/dashboard.css';

const RoutesComponent = () => {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<DashboardPage board="assembly" />} />
        <Route path="burn-cal" element={<BurnCalPage />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
};

export default RoutesComponent;
