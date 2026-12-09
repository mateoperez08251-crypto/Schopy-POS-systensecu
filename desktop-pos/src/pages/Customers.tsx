import React, { useMemo, useState } from 'react';
import { Search, Plus, Filter, MoreVertical, User, Mail, Phone, MapPin, Users, FileText, Tag, CreditCard, AlertTriangle } from 'lucide-react';
import CustomerFormModal from '../components/customers/CustomerFormModal';
import CustomerPricesModal from '../components/customers/CustomerPricesModal';
import CustomerCreditsModal from '../components/customers/CustomerCreditsModal';
import { useAuth } from '../context/AuthContext';
import { addCustomer, deleteCustomer, updateCustomer } from '../firebase/customersService';
import { logAuditEvent } from '../firebase/auditService';
import { getSaleBalanceDue, isCreditOverdue, isCreditSale, roundMoney, saleBelongsToCustomer } from '../utils/creditHelpers';
import { toDayKey } from '../utils/dateRanges';

const Customers = ({
  customers,
  inventory,
  salesHistory = [],
  showToast,
}: {
  customers: any[];
  setCustomers: (cust: any[]) => void;
  inventory: any[];
  salesHistory?: any[];
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}) => {
  const { userData, companyId, currentUser } = useAuth();
  const currency = userData?.currency || '$';
  const [searchTerm, setSearchTerm] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState('Todos');
  const [showFilters, setShowFilters] = useState(false);
  const [activeMenu, setActiveMenu] = useState<string | null>(null);
  const [pricesCustomer, setPricesCustomer] = useState<any | null>(null);
  const [creditsCustomer, setCreditsCustomer] = useState<any | null>(null);

  const todayIso = toDayKey(new Date());

  // Saldo pendiente por cobrar calculado en vivo por cliente
  const creditSummaryByCustomer = useMemo(() => {
    const map = new Map<string, { balance: number; pendingCount: number; totalCreditSales: number; hasOverdue: boolean }>();
    const activeCreditSales = salesHistory.filter((s) => s.status !== 'returned' && isCreditSale(s));

    customers.forEach((c) => {
      let balance = 0;
      let pendingCount = 0;
      let totalCreditSales = 0;
      let hasOverdue = false;
      activeCreditSales.forEach((sale) => {
        if (!saleBelongsToCustomer(sale, c)) return;
        totalCreditSales += 1;
        const bal = getSaleBalanceDue(sale);
        if (bal > 0) {
          balance = roundMoney(balance + bal);
          pendingCount += 1;
          if (isCreditOverdue(sale, todayIso)) hasOverdue = true;
        }
      });
      map.set(c.id, { balance, pendingCount, totalCreditSales, hasOverdue });
    });
    return map;
  }, [customers, salesHistory, todayIso]);

  const totalAccountsReceivable = useMemo(
    () =>
      roundMoney(
        salesHistory
          .filter((s) => s.status !== 'returned' && isCreditSale(s))
          .reduce((acc, s) => acc + getSaleBalanceDue(s), 0)
      ),
    [salesHistory]
  );

  const handleAddCustomer = async (data: any) => {
    if (!userData?.companyId) return;

    const newCustomer = {
      name: data.name,
      documentId: data.documentId,
      email: data.email,
      phone: data.phone,
      address: data.address,
      points: 0,
      status: 'Activo',
      registeredDate: new Date().toISOString().split('T')[0]
    };

    try {
      await addCustomer(userData.companyId, newCustomer);
      if (showToast) showToast('Cliente agregado exitosamente', 'success');
      setIsModalOpen(false);
    } catch (error) {
      console.error(error);
      if (showToast) showToast('Error al agregar el cliente', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    if (window.confirm('¿Estás seguro de eliminar este cliente?')) {
      try {
        await deleteCustomer(id);
        if (showToast) showToast('Cliente eliminado', 'info');
      } catch (error) {
        console.error(error);
        if (showToast) showToast('Error al eliminar', 'error');
      }
      setActiveMenu(null);
    }
  };

  const handleSavePrices = async (customPrices: Record<string, number>) => {
    await updateCustomer(pricesCustomer.id, { customPrices });
    logAuditEvent(
      userData?.companyId || companyId || 'local',
      currentUser?.uid || currentUser?.id || 'local',
      userData?.name || 'Usuario Local',
      'Precios Únicos Actualizados',
      `${pricesCustomer.name} ahora tiene ${Object.keys(customPrices).length} precio(s) único(s).`,
      'warning'
    );
    if (showToast) showToast('Precios únicos guardados', 'success');
  };

  const filteredCustomers = customers.filter(c => {
    const matchesSearch =
      String(c.name || '').toLowerCase().includes(searchTerm.toLowerCase()) ||
      String(c.documentId || '').toLowerCase().includes(searchTerm.toLowerCase());
    if (!matchesSearch) return false;
    if (statusFilter === 'Con Crédito') {
      return (creditSummaryByCustomer.get(c.id)?.balance || 0) > 0;
    }
    return statusFilter === 'Todos' || c.status === statusFilter;
  });

  return (
    <div style={{ padding: '24px', maxWidth: '1200px', margin: '0 auto', width: '100%' }}>
      <div className="flex-between" style={{ marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '12px' }}>
            <Users size={28} color="var(--accent-primary)" /> Directorio de Clientes
          </h1>
          <p style={{ color: 'var(--text-secondary)', marginTop: '4px' }}>Gestiona clientes, precios únicos y cuentas por cobrar a crédito</p>
        </div>
        <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
          {totalAccountsReceivable > 0 && (
            <button
              type="button"
              onClick={() => setStatusFilter(statusFilter === 'Con Crédito' ? 'Todos' : 'Con Crédito')}
              style={{
                padding: '9px 14px',
                borderRadius: '10px',
                border: '1px solid #D97706',
                background: statusFilter === 'Con Crédito' ? '#D97706' : 'rgba(217, 119, 6, 0.1)',
                color: statusFilter === 'Con Crédito' ? '#FFFFFF' : '#B45309',
                fontWeight: 700,
                fontSize: '0.84rem',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '7px',
              }}
            >
              <CreditCard size={16} /> Por Cobrar: {currency}{totalAccountsReceivable.toFixed(2)}
            </button>
          )}
          <button 
            className="btn btn-primary" 
            style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
            onClick={() => setIsModalOpen(true)}
          >
            <Plus size={18} /> Nuevo Cliente
          </button>
        </div>
      </div>

      <div style={{ marginBottom: '24px', display: 'flex', gap: '16px', alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: 1 }}>
          <div style={{ 
            position: 'absolute', left: 0, top: 0, bottom: 0, width: '48px', 
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'transparent', borderTopLeftRadius: '12px', borderBottomLeftRadius: '12px'
          }}>
            <Search size={20} color="var(--text-muted)" />
          </div>
          <input 
            type="text" 
            placeholder="Buscar cliente por nombre o Cédula/RNC..." 
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{ 
              width: '100%', padding: '16px 20px 16px 48px', 
              fontSize: '1rem', color: 'var(--text-primary)', 
              background: 'var(--bg-card)', 
              border: '1px solid var(--border-light)', 
              borderRadius: '12px',
              outline: 'none',
              boxShadow: searchTerm ? '0 0 0 2px var(--accent-primary)' : '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)',
              transition: 'all 0.2s ease'
            }}
            onFocus={(e) => e.target.style.boxShadow = '0 0 0 2px var(--accent-primary), 0 0 20px rgba(79, 70, 229, 0.15)'}
            onBlur={(e) => e.target.style.boxShadow = searchTerm ? '0 0 0 2px var(--accent-primary)' : '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)'}
          />
        </div>
        
        <div style={{ position: 'relative' }}>
          <button 
            style={{ 
              display: 'flex', alignItems: 'center', gap: '8px', 
              padding: '0 24px', height: '54px',
              background: statusFilter !== 'Todos' ? 'var(--accent-primary)' : 'var(--bg-card)', 
              border: '1px solid',
              borderColor: statusFilter !== 'Todos' ? 'var(--accent-primary)' : 'var(--border-light)',
              borderRadius: '12px', color: statusFilter !== 'Todos' ? 'white' : 'var(--text-primary)',
              fontWeight: 600, cursor: 'pointer', transition: 'all 0.2s ease',
              boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)'
            }}
            onClick={() => setShowFilters(!showFilters)}
          >
            <Filter size={20} /> {statusFilter !== 'Todos' ? statusFilter : 'Filtros'}
          </button>
          
          {showFilters && (
            <div style={{
              position: 'absolute', top: '100%', right: 0, marginTop: '8px',
              background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-light)',
              boxShadow: '0 10px 25px rgba(0,0,0,0.1)', zIndex: 10, width: '150px', overflow: 'hidden'
            }}>
              {['Todos', 'Con Crédito', 'Activo', 'Inactivo'].map((status, idx, arr) => (
                <div key={status} onClick={() => { setStatusFilter(status); setShowFilters(false); }}
                  style={{
                    padding: '12px 16px', cursor: 'pointer', fontSize: '0.9rem', fontWeight: 500,
                    color: statusFilter === status ? 'var(--accent-primary)' : 'var(--text-primary)',
                    background: statusFilter === status ? 'rgba(79, 70, 229, 0.05)' : 'transparent',
                    borderBottom: idx < arr.length - 1 ? '1px solid var(--border-light)' : 'none'
                  }}
                  className="hover:bg-[var(--bg-app)]"
                >
                  {status}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '20px' }}>
        {filteredCustomers.length === 0 ? (
          <div style={{ gridColumn: '1 / -1', padding: '40px', textAlign: 'center', color: 'var(--text-muted)' }}>
            No se encontraron clientes con esos datos.
          </div>
        ) : (
          filteredCustomers.map(customer => {
            const cred = creditSummaryByCustomer.get(customer.id) || { balance: 0, pendingCount: 0, totalCreditSales: 0, hasOverdue: false };
            return (
            <div key={customer.id} className="card animate-item" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div className="flex-between" style={{ alignItems: 'flex-start' }}>
                <div style={{ display: 'flex', gap: '12px' }}>
                  <div style={{ width: '48px', height: '48px', borderRadius: '12px', background: 'var(--bg-app)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <User size={24} color="var(--accent-primary)" />
                  </div>
                  <div>
                    <h3 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)' }}>{customer.name}</h3>
                    <span style={{ fontSize: '0.75rem', fontWeight: 600, color: customer.status === 'Activo' ? 'var(--accent-success)' : 'var(--text-muted)', background: 'var(--bg-app)', padding: '2px 8px', borderRadius: '12px', display: 'inline-block', marginTop: '4px' }}>
                      {customer.status}
                    </span>
                  </div>
                </div>
                <div style={{ position: 'relative' }}>
                  <button onClick={() => setActiveMenu(activeMenu === customer.id ? null : customer.id)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}>
                    <MoreVertical size={20} />
                  </button>
                  
                  {activeMenu === customer.id && (
                    <div style={{
                      position: 'absolute', top: '100%', right: 0, marginTop: '4px',
                      background: 'var(--bg-card)', borderRadius: '8px', border: '1px solid var(--border-light)',
                      boxShadow: '0 4px 15px rgba(0,0,0,0.1)', zIndex: 10, width: '150px', overflow: 'hidden'
                    }}>
                      <div
                        onClick={() => {
                          setCreditsCustomer(customer);
                          setActiveMenu(null);
                        }}
                        style={{ padding: '10px 16px', fontSize: '0.85rem', cursor: 'pointer', borderBottom: '1px solid var(--border-light)' }} className="hover:bg-[var(--bg-app)]"
                      >
                        Créditos / Abonar
                      </div>
                      <div
                        onClick={() => {
                          setPricesCustomer(customer);
                          setActiveMenu(null);
                        }}
                        style={{ padding: '10px 16px', fontSize: '0.85rem', cursor: 'pointer', borderBottom: '1px solid var(--border-light)' }} className="hover:bg-[var(--bg-app)]"
                      >
                        Precios únicos
                      </div>
                      <div
                        onClick={() => {
                           if (showToast) showToast('Función de editar próximamente', 'info');
                           setActiveMenu(null);
                        }}
                        style={{ padding: '10px 16px', fontSize: '0.85rem', cursor: 'pointer', borderBottom: '1px solid var(--border-light)' }} className="hover:bg-[var(--bg-app)]"
                      >
                        Editar
                      </div>
                      {userData?.role === 'admin' && (
                        <div 
                          onClick={() => handleDelete(customer.id)}
                          style={{ padding: '10px 16px', fontSize: '0.85rem', cursor: 'pointer', color: 'var(--accent-danger)' }} className="hover:bg-[var(--bg-app)]"
                        >
                          Eliminar
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.9rem', color: 'var(--text-secondary)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <div style={{ width: '20px' }}><FileText size={14} /></div>
                  <span>Doc: <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{customer.documentId}</span></span>
                </div>
                {customer.phone && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '20px' }}><Phone size={14} /></div>
                    <span>{customer.phone}</span>
                  </div>
                )}
                {customer.email && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '20px' }}><Mail size={14} /></div>
                    <span>{customer.email}</span>
                  </div>
                )}
                {customer.address && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{ width: '20px' }}><MapPin size={14} /></div>
                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{customer.address}</span>
                  </div>
                )}
                {Object.keys(customer.customPrices || {}).length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--accent-success)', fontWeight: 600 }}>
                    <div style={{ width: '20px' }}><Tag size={14} /></div>
                    <span>{Object.keys(customer.customPrices).length} precio(s) único(s)</span>
                  </div>
                )}
              </div>

              <div style={{ marginTop: 'auto', paddingTop: '14px', borderTop: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Saldo a Crédito</p>
                    <p style={{ fontSize: '1.1rem', fontWeight: 800, color: cred.balance > 0 ? (cred.hasOverdue ? 'var(--accent-danger)' : '#D97706') : 'var(--accent-success)' }}>
                      {currency}{cred.balance.toFixed(2)}
                    </p>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Puntos</p>
                    <p style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--accent-primary)' }}>
                      {(Number(customer.points) || 0).toLocaleString()} pts
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setCreditsCustomer(customer)}
                  className="btn btn-outline"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '7px',
                    borderColor: cred.balance > 0 ? (cred.hasOverdue ? 'var(--accent-danger)' : '#D97706') : 'var(--border-medium)',
                    color: cred.balance > 0 ? (cred.hasOverdue ? 'var(--accent-danger)' : '#B45309') : 'var(--text-primary)',
                    background: cred.balance > 0 ? 'rgba(245, 158, 11, 0.08)' : 'var(--bg-app)',
                  }}
                >
                  {cred.hasOverdue ? <AlertTriangle size={15} /> : <CreditCard size={15} />}
                  {cred.balance > 0
                    ? `Abonar Crédito (${cred.pendingCount} fact.)`
                    : cred.totalCreditSales > 0
                    ? `Ver Historial de Créditos (${cred.totalCreditSales})`
                    : 'Ver Cuenta de Crédito'}
                </button>
              </div>
            </div>
            );
          })
        )}
      </div>

      <CustomerFormModal 
        isOpen={isModalOpen} 
        onClose={() => setIsModalOpen(false)} 
        onSubmit={handleAddCustomer}
      />

      {pricesCustomer && (
        <CustomerPricesModal
          customer={pricesCustomer}
          inventory={inventory}
          currency={currency}
          onClose={() => setPricesCustomer(null)}
          onSave={handleSavePrices}
        />
      )}

      <CustomerCreditsModal
        isOpen={Boolean(creditsCustomer)}
        onClose={() => setCreditsCustomer(null)}
        customer={creditsCustomer}
        salesHistory={salesHistory}
        currency={currency}
        showToast={showToast}
      />
    </div>
  );
};

export default Customers;
