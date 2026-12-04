import React from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { PlatformProvider } from "./context/PlatformContext";
import DashboardLayout from "./layouts/DashboardLayout";
import DashboardPage from "./pages/DashboardPage";
import JourneyPlannerPage from "./pages/JourneyPlannerPage";
import LiveMonitoringPage from "./pages/LiveMonitoringPage";
import RestStopsPage from "./pages/RestStopsPage";
import BudgetPlannerPage from "./pages/BudgetPlannerPage";

export default function App() {
  return (
    <PlatformProvider>
      <BrowserRouter>
        <DashboardLayout>
          <Routes>
            <Route path="/" element={<DashboardPage />} />
            <Route path="/journey" element={<JourneyPlannerPage />} />
            <Route path="/monitoring" element={<LiveMonitoringPage />} />
            <Route path="/stops" element={<RestStopsPage />} />
            <Route path="/budget" element={<BudgetPlannerPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </DashboardLayout>
      </BrowserRouter>
    </PlatformProvider>
  );
}
