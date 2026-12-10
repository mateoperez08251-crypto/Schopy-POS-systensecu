import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { 
  LayoutDashboard, ShoppingBag, Package, Calendar as CalendarIcon, 
  BarChart2, ShieldAlert, MoreHorizontal, Settings, HelpCircle, 
  ArrowUpRight, LogOut, Menu, X, Truck, Users, Wallet, Wrench, Cloud,
  AlertTriangle, Barcode, Smartphone, CreditCard
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useBusiness } from '../context/BusinessContext';
import { useSeasonalTheme } from '../context/SeasonalThemeContext';
import { SidebarPineSprig, SidebarSnowDrift } from '../theme/SidebarFestiveDecor';
import { useT } from '../i18n/LanguageContext';
import { version } from '../../package.json';

const Sidebar = ({
  onOpenRestockModal,
  pendingCreditCount = 0,
}: {
  onOpenRestockModal?: () => void;
  pendingCreditCount?: number;
}) => {
  const [isCollapsed, setIsCollapsed] = useState(false);
  const { logout, userData, hasPremium } = useAuth();
  const { hasFeature } = useBusiness();
  const { logoSrc, isChristmas } = useSeasonalTheme();
  const t = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);

  React.useEffect(() => {
    if (!pendingNavigation) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPendingNavigation(null);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        (window as any).posCartActive = false;
        navigate(pendingNavigation);
        setPendingNavigation(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingNavigation, navigate]);

  React.useEffect(() => {
    (window as any).showPosExitWarning = (path: string) => {
      setPendingNavigation(path);
    };
    return () => {
      delete (window as any).showPosExitWarning;
    };
  }, []);

  const handleLinkClick = (e: React.MouseEvent, path: string) => {
    if ((window as any).posCartActive) {
      e.preventDefault();
      setPendingNavigation(path);
    }
  };
  
  const navItems = [
    { icon: LayoutDashboard, label: t('nav.dashboard'), key: 'dashboard', path: '/', guide: 'nav-dashboard' },
    { 
      icon: ShoppingBag, 
      label: t('nav.sales'), 
      key: 'sales',
      path: '/pos',
      guide: 'nav-sales',
      subItems: [
        { label: t('nav.pos'), path: '/pos', guide: 'nav-pos' },
        ...(hasPremium('voucherNCF') ? [{ label: t('nav.voucherPos'), path: '/voucher-pos', guide: 'nav-voucher-pos' }] : []),
        { label: 'Cotizaciones', path: '/quotes' },
        { label: t('nav.history'), path: '/sales-history', guide: 'nav-sales-history' }
      ]
    },
    { icon: Wallet, label: t('nav.cash'), key: 'cash', path: '/cash-register', guide: 'nav-cash-register' },
    { icon: Smartphone, label: t('nav.repairs'), key: 'repairs', path: '/repairs', guide: 'nav-repairs', feature: 'cellphoneRepairs' as const },
    {
      icon: Package,
      label: t('nav.inventory'),
      key: 'inventory',
      path: '/inventory',
      guide: 'nav-inventory',
      subItems: [
        { label: 'Productos', path: '/inventory' },
        { label: 'Consulta de Inventario', path: '/inventory-lookup' },
        { label: t('nav.barcodes'), path: '/barcode-generator', guide: 'nav-barcodes' },
      ],
    },
    {
      icon: Truck,
      label: t('nav.suppliers'),
      key: 'suppliers',
      path: '/suppliers',
      guide: 'nav-suppliers',
      subItems: [
        { label: t('nav.directory'), path: '/suppliers' },
        { label: 'Nueva Entrada', path: '/receivings/new' },
        { label: t('nav.receivings'), path: '/receivings' },
        { label: t('nav.restock'), action: 'restock' }
      ]
    },
    {
      icon: Users,
      label: t('nav.customers'),
      key: 'customers',
      path: '/customers',
      guide: 'nav-customers',
      subItems: [
        { label: 'Directorio de Clientes', path: '/customers' },
        { label: 'Cuentas por Cobrar', path: '/credit-accounts', badge: pendingCreditCount }
      ]
    },
    { icon: Wrench, label: t('nav.mechanics'), key: 'mechanics', path: '/mechanics-dashboard', feature: 'mechanics' as const },
    ...(hasPremium('multiCashier') ? [{ icon: ShieldAlert, label: t('nav.staff'), key: 'staff', path: '/staff', guide: 'nav-staff' }] : []),
    ...(hasPremium('cloudBackup') ? [{ icon: Cloud, label: t('nav.backup'), key: 'backup', path: '/backup', guide: 'nav-backup' }] : []),
    ...(hasPremium('auditAI') ? [{ icon: ShieldAlert, label: t('nav.audit'), key: 'audit', path: '/audit', guide: 'nav-audit' }] : [])
  ].filter(item => !item.feature || hasFeature(item.feature));

  const [expandedMenu, setExpandedMenu] = useState<string | null>('sales');

  React.useEffect(() => {
    const p = location.pathname;
    if (p === '/customers' || p === '/credit-accounts') setExpandedMenu('customers');
    else if (p === '/inventory' || p === '/inventory-lookup' || p === '/barcode-generator') setExpandedMenu('inventory');
    else if (p === '/suppliers' || p.startsWith('/receivings')) setExpandedMenu('suppliers');
    else if (p === '/pos' || p === '/voucher-pos' || p === '/quotes' || p === '/sales-history') setExpandedMenu('sales');
  }, [location.pathname]);

  return (
    <aside className="sidebar" style={{ 
      width: isCollapsed ? '72px' : '260px', 
      minWidth: isCollapsed ? '72px' : '260px',
      transition: 'width 0.3s cubic-bezier(0.4, 0, 0.2, 1), min-width 0.3s cubic-bezier(0.4, 0, 0.2, 1)',
      overflowX: 'hidden',
      overflowY: 'auto'
    }}>
      {/* Logo + Hamburguesa */}
      <div className="sidebar-brand-box" style={{ display: 'flex', alignItems: 'center', gap: '11px', marginBottom: '32px' }}>
        {isChristmas && !isCollapsed && <SidebarPineSprig />}
        <img
          src={userData?.logoUrl || logoSrc}
          alt={userData?.companyName || 'Schopy POS'}
          onClick={() => setIsCollapsed(!isCollapsed)}
          style={{
            width: '38px',
            height: '38px',
            flexShrink: 0,
            cursor: 'pointer',
            display: 'block',
            objectFit: 'contain',
            borderRadius: userData?.logoUrl ? '8px' : undefined,
          }}
        />
        {!isCollapsed && (
          <>
            <div style={{ lineHeight: 1.2, minWidth: 0, flex: 1 }}>
              <h2
                title={userData?.companyName || 'Schopy'}
                style={{
                  fontSize: userData?.logoUrl && userData?.companyName ? '1.05rem' : '1.25rem',
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {userData?.logoUrl && userData?.companyName ? userData.companyName : 'Schopy'}
              </h2>
              <span style={{ display: 'block', fontSize: '0.7rem', fontWeight: 500, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                {userData?.logoUrl && userData?.companyName ? `Schopy v${version}` : `v${version}`}
              </span>
            </div>
            <span style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', marginLeft: 'auto', background: 'var(--bg-app)', padding: '2px 6px', borderRadius: '4px', whiteSpace: 'nowrap', flexShrink: 0 }}>POS & IA</span>
          </>
        )}
      </div>

      {/* Botón Hamburguesa */}
      <button 
        onClick={() => setIsCollapsed(!isCollapsed)}
        style={{
          width: '100%', display: 'flex', alignItems: 'center', justifyContent: isCollapsed ? 'center' : 'flex-start',
          gap: '12px', padding: isCollapsed ? '10px' : '10px 12px', marginBottom: '16px',
          background: 'var(--bg-app)', border: '1px solid var(--border-light)', borderRadius: 'var(--radius-sm)',
          cursor: 'pointer', color: 'var(--text-secondary)', transition: '0.2s'
        }}
      >
        {isCollapsed ? <Menu size={18} /> : <><Menu size={18} /><span style={{ fontSize: '0.85rem', fontWeight: 500, whiteSpace: 'nowrap' }}>{t('nav.collapse')}</span></>}
      </button>

      {/* Perfil de Usuario */}
      {!isCollapsed && userData ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', padding: '12px', border: '1px solid var(--border-light)', borderRadius: 'var(--radius-md)', marginBottom: '32px' }}>
          <img src={`https://ui-avatars.com/api/?name=${encodeURIComponent(userData.name || 'User')}&background=random`} alt="Usuario" style={{ width: '36px', height: '36px', borderRadius: '50%', flexShrink: 0 }} />
          <div style={{ overflow: 'hidden' }}>
            <p style={{ fontSize: '0.85rem', fontWeight: 600, whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{userData.name}</p>
            <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{userData.role === 'admin' ? t('role.admin') : t('role.cashier')}</p>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '32px' }}>
          <img src={`https://ui-avatars.com/api/?name=${encodeURIComponent(userData?.name || 'User')}&background=random`} alt="Usuario" style={{ width: '36px', height: '36px', borderRadius: '50%' }} />
        </div>
      )}

      {/* Enlaces de Navegación */}
      <nav style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
        {navItems.map(item => (
          <div key={item.label}>
            {item.subItems ? (
              <div 
                data-guide={(item as any).guide}
                className={`nav-item ${expandedMenu === (item as any).key ? 'active' : ''}`}
                style={{ cursor: 'pointer', justifyContent: isCollapsed ? 'center' : 'flex-start' }}
                onClick={() => {
                  if (isCollapsed) setIsCollapsed(false);
                  setExpandedMenu(expandedMenu === (item as any).key ? null : (item as any).key);
                }}
                title={isCollapsed ? item.label : undefined}
              >
                <item.icon size={18} style={{ flexShrink: 0 }} />
                {!isCollapsed && (
                  <>
                    <span style={{ whiteSpace: 'nowrap', flex: 1 }}>{item.label}</span>
                    <span style={{ fontSize: '0.7rem', transform: expandedMenu === (item as any).key ? 'rotate(180deg)' : 'rotate(0deg)', transition: '0.2s' }}>▼</span>
                  </>
                )}
              </div>
            ) : (
              <NavLink 
                data-guide={(item as any).guide}
                to={item.path}
                onClick={(e) => handleLinkClick(e, item.path)}
                className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                style={{ textDecoration: 'none', justifyContent: isCollapsed ? 'center' : 'flex-start' }}
                title={isCollapsed ? item.label : undefined}
              >
                <item.icon size={18} style={{ flexShrink: 0 }} />
                {!isCollapsed && <span style={{ whiteSpace: 'nowrap' }}>{item.label}</span>}
              </NavLink>
            )}

            {/* SubItems */}
            {item.subItems && expandedMenu === (item as any).key && !isCollapsed && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', paddingLeft: '32px', marginTop: '4px', marginBottom: '8px' }}>
                {item.subItems.map((sub: any) => (
                  sub.action ? (
                    <button
                      key={sub.label}
                      type="button"
                      onClick={() => {
                        if (sub.action === 'restock' && onOpenRestockModal) onOpenRestockModal();
                      }}
                      className="nav-item"
                      style={{ background: 'none', border: 'none', width: '100%', textAlign: 'left', cursor: 'pointer', padding: '8px 12px', fontSize: '0.85rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}
                    >
                      <span>{sub.label}</span>
                    </button>
                  ) : (
                    <NavLink
                      key={sub.label}
                      data-guide={sub.guide}
                      to={sub.path!}
                      end
                      onClick={(e) => handleLinkClick(e, sub.path!)}
                      className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                      style={{ textDecoration: 'none', padding: '8px 12px', fontSize: '0.85rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                        <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'currentColor', marginRight: '8px', flexShrink: 0 }} />
                        {sub.label}
                      </span>
                      {sub.badge > 0 && (
                        <span style={{ fontSize: '0.68rem', fontWeight: 700, padding: '1px 6px', borderRadius: '4px', background: 'var(--accent-warning-light)', color: 'var(--accent-warning)', fontVariantNumeric: 'tabular-nums' }}>
                          {sub.badge}
                        </span>
                      )}
                    </NavLink>
                  )
                ))}
              </div>
            )}
          </div>
        ))}

        {/* Accesos Rápidos (solo expandido) */}
        {!isCollapsed && (
          <>
            <div style={{ marginTop: '24px', marginBottom: '8px', fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-muted)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 12px' }}>
              {t('nav.quickAccess')}
              <MoreHorizontal size={14} />
            </div>
            <NavLink to="/suppliers" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} style={{ textDecoration: 'none' }}>
              <div style={{width:'8px',height:'8px',borderRadius:'50%',border:'2px solid var(--text-muted)', flexShrink: 0}}></div> 
              {t('nav.suppliers')}
            </NavLink>
            <NavLink to="/customers" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} style={{ textDecoration: 'none' }}>
              <div style={{width:'8px',height:'8px',borderRadius:'50%',border:'2px solid var(--text-muted)', flexShrink: 0}}></div> 
              {t('nav.frequentCustomers')}
            </NavLink>
            <NavLink to="/sales-history" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} style={{ textDecoration: 'none' }}>
              <div style={{width:'8px',height:'8px',borderRadius:'50%',border:'2px solid var(--text-muted)', flexShrink: 0}}></div> 
              {t('nav.cashCuts')}
            </NavLink>
          </>
        )}
      </nav>

      {/* Footer */}
      <div style={{ marginTop: 'auto' }}>

        <NavLink data-guide="nav-settings" to="/settings" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`} style={{ textDecoration: 'none', justifyContent: isCollapsed ? 'center' : 'flex-start' }} title={isCollapsed ? t('nav.settings') : undefined}>
          <Settings size={18} style={{ flexShrink: 0 }} />
          {!isCollapsed && t('nav.settings')}
        </NavLink>
        <a 
          href="https://wa.me/18296324220"
          target="_blank"
          rel="noopener noreferrer"
          className="nav-item" 
          style={{ textDecoration: 'none', justifyContent: isCollapsed ? 'center' : 'flex-start' }} 
          title={isCollapsed ? t('nav.supportWhatsapp') : undefined} 
        >
          <HelpCircle size={18} style={{ flexShrink: 0 }} />
          {!isCollapsed && t('nav.support')}
        </a>
        
        <div style={{ marginTop: '16px' }}>
          <button 
            className="logout-btn" 
            style={{ justifyContent: isCollapsed ? 'center' : undefined }}
            onClick={async () => {
              if (!navigator.onLine) {
                alert(t('nav.offlineLogout'));
                return;
              }
              try {
                await logout();
              } catch (e) {
                console.error("Logout error", e);
              }
            }}
          >
            <div className="sign"><LogOut size={18} strokeWidth={2.5} /></div>
            {!isCollapsed && <div className="text">{t('nav.logout')}</div>}
          </button>
        </div>
      </div>
      {/* Warning Modal */}
      {pendingNavigation && createPortal(
        <div className="checkout-modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 999999, padding: '24px' }}>
          <div className="modal-content animate-modal" style={{ background: 'var(--bg-card)', borderRadius: '16px', width: '100%', maxWidth: '400px', textAlign: 'center', padding: '32px', boxShadow: '0 20px 40px rgba(0,0,0,0.3)' }}>
            <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'rgba(239, 68, 68, 0.1)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px auto' }}>
              <AlertTriangle size={32} color="var(--accent-danger)" />
            </div>
            <h2 style={{ fontSize: '1.5rem', fontWeight: 800, marginBottom: '12px', color: 'var(--text-primary)' }}>{t('exitSale.title')}</h2>
            <p style={{ color: 'var(--text-secondary)', marginBottom: '32px', fontSize: '0.95rem', lineHeight: 1.5 }}>
              {t('exitSale.body')}
            </p>
            <div style={{ display: 'flex', gap: '12px' }}>
              <button className="btn btn-outline" style={{ flex: 1, padding: '12px' }} onClick={() => setPendingNavigation(null)}>
                {t('exitSale.stay')}
              </button>
              <button className="btn btn-primary" style={{ flex: 1, padding: '12px', background: 'var(--accent-danger)', color: 'white', border: 'none' }} onClick={() => {
                (window as any).posCartActive = false;
                navigate(pendingNavigation);
                setPendingNavigation(null);
              }}>
                {t('exitSale.leave')}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
      {isChristmas && <SidebarSnowDrift />}
    </aside>
  );
};

export default Sidebar;
