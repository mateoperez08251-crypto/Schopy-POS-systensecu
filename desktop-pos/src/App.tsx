import React, { useState, useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import './index.css';

// Componentes
import Sidebar from './components/Sidebar';
import OfflineOverlay from './components/OfflineOverlay';
import TopNav from './components/TopNav';
import AccountBlockedScreen from './components/AccountBlockedScreen';
import { ErrorBoundary } from './components/ErrorBoundary';

// Páginas
import Dashboard from './pages/Dashboard';
import POS from './pages/POS';
import VoucherPOS from './pages/VoucherPOS';
import Inventory from './pages/Inventory';
import Audit from './pages/Audit';
import SalesHistory from './pages/SalesHistory';
import CompanyAuthScreen from './pages/CompanyAuthScreen';
import LocalLogin from './pages/LocalLogin';
import Suppliers from './pages/Suppliers';
import Receivings from './pages/Receivings';
import NewReceiving from './pages/NewReceiving';
import Customers from './pages/Customers';
import Staff from './pages/Staff';
import BackupScreen from './pages/BackupScreen';
import Settings from './pages/Settings';
import MechanicDashboard from './pages/MechanicDashboard';
import Help from './pages/Help';
import CashRegister from './pages/CashRegister';
import CreditAccounts from './pages/CreditAccounts';
import Quotes from './pages/Quotes';
import RestockModal from './components/inventory/RestockModal';
import UpdateModal from './components/UpdateModal';
import InteractiveGuideOverlay from './components/guide/InteractiveGuideOverlay';
import { VoiceAssistantProvider } from './context/VoiceAssistantContext';

import { useAuth } from './context/AuthContext';
import { useBusiness } from './context/BusinessContext';
import { useSeasonalTheme } from './context/SeasonalThemeContext';
import BusinessTypeSetup from './pages/BusinessTypeSetup';
import { subscribeToInventory } from './firebase/inventoryService';
import { subscribeToCustomers } from './firebase/customersService';
import { subscribeToSales } from './firebase/localSalesService';
import { subscribeToSuppliers } from './firebase/suppliersService';
import { startAutoBackupSchedule, triggerAutoBackup } from './services/autoBackup';
import { initDataSyncSubsystem } from './services/lanSync';
import { installGlobalErrorHandlers } from './services/errorReporter';
import { mergeSuppliersWithInventory } from './utils/suppliers';
import { getSaleBalanceDue, isCreditSale } from './utils/creditHelpers';

const BarcodeGenerator = React.lazy(() => import('./pages/BarcodeGenerator'));
const InventoryLookup = React.lazy(() => import('./pages/InventoryLookup'));
const CellphoneRepairs = React.lazy(() => import('./pages/CellphoneRepairs'));
const SeasonalLayer = React.lazy(() => import('./theme/SeasonalLayer'));

function App() {
  const [salesHistory, setSalesHistory] = useState<any[]>([]);
  const [inventory, setInventory] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [customers, setCustomers] = useState<any[]>([]);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [isRestockModalOpen, setIsRestockModalOpen] = useState(false);
  const [restockInitialSearch, setRestockInitialSearch] = useState('');

  const pendingCreditDebtorsCount = React.useMemo(() => {
    const keys = new Set<string>();
    salesHistory.forEach((s) => {
      if (s?.status === 'returned' || !isCreditSale(s)) return;
      if (getSaleBalanceDue(s) <= 0.01) return;
      const k = String(s.creditCustomerId || s.customerId || s.clientRnc || s.client || s.id).trim().toLowerCase();
      if (k) keys.add(k);
    });
    return keys.size;
  }, [salesHistory]);

  const openRestockModal = (initialQuery = '') => {
    setRestockInitialSearch(initialQuery);
    setIsRestockModalOpen(true);
  };

  const { firebaseUser, companyId, currentUser, userData, isCompanyBlocked, hasPremium } = useAuth();
  const { businessType, isLoading: isBusinessLoading, hasFeature } = useBusiness();
  const { isChristmas, reduceMotion } = useSeasonalTheme();

  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const sortedSuppliers = React.useMemo(
    () => mergeSuppliersWithInventory(suppliers, inventory),
    [suppliers, inventory]
  );

  // Telemetría global de errores hacia el Monitor de Errores del Super Admin
  useEffect(() => {
    if (!companyId) return;
    return installGlobalErrorHandlers(() => ({
      companyId,
      companyName: userData?.companyName || 'Tienda',
      userName: currentUser?.name || 'Sistema',
    }));
  }, [companyId, userData?.companyName, currentUser?.name]);

  // Respaldo automático permanente en segundo plano + carpeta visible de datos y servidor LAN
  useEffect(() => {
    const stopLanSync = initDataSyncSubsystem();
    const stopBackupSchedule = startAutoBackupSchedule(5 * 60 * 1000);
    triggerAutoBackup(2500);
    return () => {
      stopLanSync();
      stopBackupSchedule();
    };
  }, []);

  useEffect(() => {
    if (!effectiveCompanyId) return;

    const unsubInventory = subscribeToInventory(effectiveCompanyId, (items) => {
      setInventory(items);
    });
    const unsubCustomers = subscribeToCustomers(effectiveCompanyId, (items) => {
      setCustomers(items);
    });
    const unsubSuppliers = subscribeToSuppliers(effectiveCompanyId, (items) => {
      setSuppliers(items);
    });
    const unsubSales = subscribeToSales(effectiveCompanyId, (items) => {
      setSalesHistory(
        items.sort((a: any, b: any) => {
          const da = a.createdAt || a.date || '';
          const db = b.createdAt || b.date || '';
          return db.localeCompare(da);
        })
      );
    });
    return () => {
      unsubInventory();
      unsubCustomers();
      unsubSuppliers();
      unsubSales();
    };
  }, [effectiveCompanyId]);

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  let content;
  if (!firebaseUser) {
    content = <CompanyAuthScreen />;
  } else if (isCompanyBlocked) {
    content = <AccountBlockedScreen />;
  } else if (isBusinessLoading) {
    content = null;
  } else if (!businessType) {
    content = <BusinessTypeSetup />;
  } else if (!currentUser) {
    content = <LocalLogin />;
  } else {
    content = (
      <Router>
        <VoiceAssistantProvider
          inventory={inventory}
          salesHistory={salesHistory}
          setSalesHistory={setSalesHistory}
          customers={customers}
          showToast={showToast}
        >
          <div className="app-layout">
            <OfflineOverlay />
            <Sidebar
              onOpenRestockModal={() => openRestockModal('')}
              pendingCreditCount={pendingCreditDebtorsCount}
            />
            <div className="main-content">
              <TopNav title="" />
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/pos" element={<POS salesHistory={salesHistory} setSalesHistory={setSalesHistory} inventory={inventory} />} />
                {hasPremium('voucherNCF') && (
                  <Route path="/voucher-pos" element={<VoucherPOS salesHistory={salesHistory} setSalesHistory={setSalesHistory} inventory={inventory} />} />
                )}
                <Route path="/quotes" element={<Quotes inventory={inventory} customers={customers} showToast={showToast} />} />
                <Route path="/sales-history" element={<SalesHistory salesHistory={salesHistory} inventory={inventory} showToast={showToast} />} />
                <Route path="/cash-register" element={<CashRegister salesHistory={salesHistory} setSalesHistory={setSalesHistory} showToast={showToast} />} />
                <Route path="/inventory" element={<Inventory inventory={inventory} setInventory={setInventory} suppliers={sortedSuppliers} showToast={showToast} />} />
                <Route
                  path="/inventory-lookup"
                  element={
                    <React.Suspense fallback={null}>
                      <InventoryLookup inventory={inventory} suppliers={sortedSuppliers} showToast={showToast} />
                    </React.Suspense>
                  }
                />
                <Route
                  path="/barcode-generator"
                  element={
                    <React.Suspense fallback={null}>
                      <BarcodeGenerator inventory={inventory} showToast={showToast} />
                    </React.Suspense>
                  }
                />
                <Route
                  path="/suppliers"
                  element={
                    <Suppliers
                      suppliers={sortedSuppliers}
                      setSuppliers={setSuppliers}
                      inventory={inventory}
                      onOpenRestockForSupplier={(supplierName) => openRestockModal(supplierName)}
                      showToast={showToast}
                    />
                  }
                />
                <Route
                  path="/customers"
                  element={
                    <Customers
                      customers={customers}
                      setCustomers={setCustomers}
                      inventory={inventory}
                      salesHistory={salesHistory}
                      showToast={showToast}
                    />
                  }
                />
                <Route
                  path="/credit-accounts"
                  element={
                    <CreditAccounts
                      customers={customers}
                      salesHistory={salesHistory}
                      showToast={showToast}
                    />
                  }
                />
                {hasPremium('multiCashier') && <Route path="/staff" element={<Staff showToast={showToast} />} />}
                {hasFeature('mechanics') && <Route path="/mechanics-dashboard" element={<MechanicDashboard />} />}
                {hasFeature('cellphoneRepairs') && (
                  <Route
                    path="/repairs"
                    element={
                      <React.Suspense fallback={null}>
                        <CellphoneRepairs showToast={showToast} />
                      </React.Suspense>
                    }
                  />
                )}
                <Route path="/receivings/new" element={<NewReceiving inventory={inventory} setInventory={setInventory} suppliers={sortedSuppliers} showToast={showToast} />} />
                <Route path="/receivings" element={<Receivings suppliers={sortedSuppliers} />} />
                {hasPremium('auditAI') && <Route path="/audit" element={<Audit />} />}
                {hasPremium('cloudBackup') && <Route path="/backup" element={<BackupScreen />} />}
                <Route path="/settings" element={<Settings />} />
                <Route path="/help" element={<Help />} />
                <Route
                  path="*"
                  element={
                    <div className="card" style={{ padding: '40px', maxWidth: '520px', margin: '48px auto', textAlign: 'center' }}>
                      <h2 style={{ fontSize: '1.25rem', fontWeight: 700, marginBottom: '8px' }}>Módulo no disponible</h2>
                      <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: '20px' }}>
                        Esta sección no está habilitada para tu tienda en este momento. Contacta a soporte de Schopy POS si deseas activarla.
                      </p>
                      <a href="/" className="btn btn-primary" style={{ textDecoration: 'none' }}>
                        Volver al Panel Principal
                      </a>
                    </div>
                  }
                />
              </Routes>
            </div>

            {toast && (
              <div
                style={{
                  position: 'fixed',
                  bottom: '32px',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  background: toast.type === 'success' ? 'var(--accent-success)' : toast.type === 'error' ? 'var(--accent-danger)' : 'var(--accent-primary)',
                  color: 'white',
                  padding: '12px 24px',
                  borderRadius: '12px',
                  fontWeight: 600,
                  boxShadow: '0 10px 25px rgba(0,0,0,0.2)',
                  zIndex: 10000,
                  animation: 'toastSlideUp 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275) forwards',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                }}
              >
                {toast.message}
              </div>
            )}

            <RestockModal
              isOpen={isRestockModalOpen}
              onClose={() => {
                setIsRestockModalOpen(false);
                setRestockInitialSearch('');
              }}
              inventory={inventory}
              suppliers={sortedSuppliers}
              initialSearch={restockInitialSearch}
              showToast={showToast}
            />
            <InteractiveGuideOverlay />
          </div>
        </VoiceAssistantProvider>
      </Router>
    );
  }

  return (
    <ErrorBoundary companyId={companyId} companyName={userData?.companyName} userName={currentUser?.name}>
      <UpdateModal />
      {content}
      {isChristmas && (
        <React.Suspense fallback={null}>
          <SeasonalLayer reduceMotion={reduceMotion} />
        </React.Suspense>
      )}
    </ErrorBoundary>
  );
}

export default App;
