import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';
import { LicenseProvider } from './context/LicenseContext';
import { LicenseGate } from './components/license/LicenseGate';
import { AppShell } from './components/layout/AppShell';
import { DashboardPage } from './pages/DashboardPage';
import { CalculatorPage } from './pages/CalculatorPage';
import { TripsPage } from './pages/TripsPage';
import { TripDetailPage } from './pages/TripDetailPage';
import { FuelPage } from './pages/FuelPage';
import { MaintenancePage } from './pages/MaintenancePage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsPage } from './pages/SettingsPage';
import { AdminPage } from './pages/AdminPage';

export const App: React.FC = () => {
  return (
    <ThemeProvider>
      <ToastProvider>
        <BrowserRouter>
          <Routes>
            {/* Owner-only Admin Management Route (server-side authenticated via Supabase Auth + admin_users) */}
            <Route path="/admin" element={<AdminPage />} />

            {/* Customer Application Routes (protected by offline-capable Lifetime License Gate) */}
            <Route
              path="/*"
              element={
                <LicenseProvider>
                  <LicenseGate>
                    <AppShell>
                      <Routes>
                        <Route path="/" element={<DashboardPage />} />
                        <Route path="/calculator" element={<CalculatorPage />} />
                        <Route path="/trips" element={<TripsPage />} />
                        <Route path="/trips/:id" element={<TripDetailPage />} />
                        <Route path="/fuel" element={<FuelPage />} />
                        <Route path="/maintenance" element={<MaintenancePage />} />
                        <Route path="/expenses" element={<Navigate to="/maintenance" replace />} />
                        <Route path="/reports" element={<ReportsPage />} />
                        <Route path="/settings" element={<SettingsPage />} />
                        <Route path="*" element={<Navigate to="/" replace />} />
                      </Routes>
                    </AppShell>
                  </LicenseGate>
                </LicenseProvider>
              }
            />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </ThemeProvider>
  );
};

export default App;
