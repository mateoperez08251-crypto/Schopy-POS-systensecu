import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ClipboardList,
  Search,
  Plus,
  Printer,
  ShoppingCart,
  Trash2,
  Calendar,
  FileText,
  Phone,
  CheckCircle2,
  Minus,
  RotateCcw,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { store, type SavedQuote } from '../services/store';
import { normalizeString, smartSearch } from '../utils/searchEngine';
import { addMoney, calcLineTotal, mulMoney, roundMoney, roundQty } from '../utils/money';
import { addDaysToIsoDate } from '../domain/credits';
import { toDayKey } from '../utils/dateRanges';
import { printQuoteTicket } from '../utils/ticketPrinter';
import RadixSelect from '../components/ui/RadixSelect';

interface QuotesProps {
  inventory: any[];
  customers: any[];
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type QuoteTab = 'list' | 'new';
type QuoteFilterStatus = 'all' | 'pending' | 'converted' | 'expired';

const QUOTE_STATUS_OPTIONS = [
  { value: 'all', label: 'Todos los estados' },
  { value: 'pending', label: 'Vigentes' },
  { value: 'converted', label: 'Convertidas a venta' },
  { value: 'expired', label: 'Vencidas' },
];

const Quotes: React.FC<QuotesProps> = ({ inventory, customers, showToast }) => {
  const navigate = useNavigate();
  const { userData, companyId, currentUser } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const currency = userData?.currency || '$';
  const taxEnabled = userData?.taxEnabled !== false;
  const taxRateVal = taxEnabled ? (userData?.taxRate !== undefined ? userData.taxRate / 100 : 0.16) : 0;
  const todayIso = toDayKey(new Date());

  const [quotes, setQuotes] = useState<SavedQuote[]>([]);
  const [tab, setTab] = useState<QuoteTab>('list');
  const [selectedQuoteId, setSelectedQuoteId] = useState<string | null>(null);

  // Filtros de listado
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const [statusFilter, setStatusFilter] = useState<QuoteFilterStatus>('all');
  const [exactDate, setExactDate] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  // Formulario de nueva cotización
  const [clientName, setClientName] = useState('');
  const [clientRnc, setClientRnc] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [validDays, setValidDays] = useState<number>(15);
  const [quoteNote, setQuoteNote] = useState('');
  const [productQuery, setProductQuery] = useState('');
  const deferredProductQuery = useDeferredValue(productQuery);
  const deferredClientName = useDeferredValue(clientName);
  const [draftItems, setDraftItems] = useState<any[]>([]);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!effectiveCompanyId) return;
    return store.quotes.subscribe(effectiveCompanyId, (data) => {
      const sorted = [...data].sort((a, b) =>
        String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || ''))
      );
      setQuotes(sorted);
    });
  }, [effectiveCompanyId]);

  const isExpiredQuote = (q: SavedQuote) =>
    q.status === 'pending' && Boolean(q.validUntil) && q.validUntil < todayIso;

  const filteredQuotes = useMemo(() => {
    const qNorm = normalizeString(deferredSearchTerm.trim());
    return quotes.filter((q) => {
      const expired = isExpiredQuote(q);
      if (statusFilter === 'pending' && (q.status !== 'pending' || expired)) return false;
      if (statusFilter === 'converted' && q.status !== 'converted') return false;
      if (statusFilter === 'expired' && !expired) return false;
      if (exactDate && q.date !== exactDate) return false;
      if (qNorm) {
        const fields = [
          q.id,
          q.client,
          q.clientRnc,
          q.clientPhone,
          q.note,
          ...(q.items || []).map((i: any) => i.name),
        ];
        if (!fields.some((f) => normalizeString(String(f || '')).includes(qNorm))) return false;
      }
      return true;
    });
  }, [quotes, deferredSearchTerm, statusFilter, exactDate, todayIso]);

  const selectedQuote = useMemo(
    () => filteredQuotes.find((q) => q.id === selectedQuoteId) || filteredQuotes[0] || null,
    [filteredQuotes, selectedQuoteId]
  );

  const kpis = useMemo(() => {
    let activeCount = 0;
    let activeTotal = 0;
    let convertedCount = 0;
    let expiredCount = 0;
    quotes.forEach((q) => {
      if (q.status === 'converted') convertedCount += 1;
      else if (isExpiredQuote(q)) expiredCount += 1;
      else if (q.status === 'pending') {
        activeCount += 1;
        activeTotal = addMoney(activeTotal, q.total);
      }
    });
    return { activeCount, activeTotal, convertedCount, expiredCount };
  }, [quotes, todayIso]);

  const productMatches = useMemo(() => {
    if (!deferredProductQuery.trim()) return [];
    return smartSearch(inventory, deferredProductQuery, ['name', 'code', 'referenceCode', 'category']).slice(0, 8);
  }, [inventory, deferredProductQuery]);

  const customerMatches = useMemo(() => {
    const q = normalizeString(deferredClientName.trim());
    if (!q) return [];
    return customers
      .filter((c) => normalizeString(c.name || '').includes(q) || normalizeString(c.documentId || '').includes(q))
      .slice(0, 5);
  }, [customers, deferredClientName]);

  const draftSubtotal = useMemo(
    () => addMoney(...draftItems.map((it) => calcLineTotal(it.price, it.quantity, it.discount || 0))),
    [draftItems]
  );
  const draftTax = mulMoney(draftSubtotal, taxRateVal);
  const draftTotal = addMoney(draftSubtotal, draftTax);

  const addProductToDraft = (product: any) => {
    setDraftItems((prev) => {
      const exists = prev.find((it) => it.id === product.id);
      if (exists) {
        return prev.map((it) => (it.id === product.id ? { ...it, quantity: roundQty(Number(it.quantity) + 1) } : it));
      }
      return [
        ...prev,
        {
          id: product.id,
          name: product.name,
          code: product.code || '',
          price: roundMoney(product.price),
          regularPrice: roundMoney(product.price),
          quantity: 1,
          discount: 0,
          unitOfMeasure: product.unitOfMeasure || 'Unidad',
          location: product.location || '',
        },
      ];
    });
    setProductQuery('');
  };

  const resetDraft = () => {
    setClientName('');
    setClientRnc('');
    setClientPhone('');
    setClientAddress('');
    setValidDays(15);
    setQuoteNote('');
    setProductQuery('');
    setDraftItems([]);
  };

  const storeInfo = {
    companyName: userData?.companyName,
    address: userData?.address,
    phone: userData?.phone,
    taxId: userData?.taxId,
    cashierName: currentUser?.name || userData?.name || 'Caja',
    currency,
  };

  const handleSaveNewQuote = async (andPrint: boolean) => {
    if (draftItems.length === 0 || isSaving) {
      if (showToast) showToast('Agrega al menos un producto a la cotización.', 'error');
      return;
    }
    const now = new Date();
    const dateStr = toDayKey(now);
    setIsSaving(true);
    try {
      const saved = await store.quotes.create(effectiveCompanyId, {
        date: dateStr,
        time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        validDays,
        validUntil: addDaysToIsoDate(dateStr, validDays),
        status: 'pending',
        client: clientName.trim() || 'Público General',
        clientRnc: clientRnc.trim(),
        clientPhone: clientPhone.trim(),
        address: clientAddress.trim(),
        note: quoteNote.trim(),
        items: draftItems,
        subtotal: draftSubtotal,
        tax: draftTax,
        deliveryFee: 0,
        total: draftTotal,
        createdBy: currentUser?.name || userData?.name || 'Caja',
      });
      if (andPrint) printQuoteTicket(saved, storeInfo);
      if (showToast) showToast(`Cotización #${saved.id} guardada correctamente.`, 'success');
      resetDraft();
      setSelectedQuoteId(saved.id);
      setTab('list');
    } catch (err: any) {
      if (showToast) showToast(err?.message || 'No se pudo guardar la cotización.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const handleLoadIntoPos = async (quote: SavedQuote) => {
    try {
      if (quote.status === 'pending') {
        await store.quotes.update(quote.id, { status: 'converted' });
      }
    } catch {
      /* continúa cargando */
    }
    navigate('/pos', { state: { loadQuote: quote } });
    if (showToast) showToast(`Cotización #${quote.id} cargada en Punto de Venta.`, 'info');
  };

  const handleDeleteQuote = async (quote: SavedQuote) => {
    if (!window.confirm(`¿Eliminar la cotización #${quote.id} de ${quote.client}?`)) return;
    try {
      await store.quotes.remove(quote.id);
      if (showToast) showToast(`Cotización #${quote.id} eliminada.`, 'info');
    } catch (err: any) {
      if (showToast) showToast(err?.message || 'Error al eliminar cotización.', 'error');
    }
  };

  return (
    <div className="module-flush">
      {/* Barra superior con pestañas + KPIs */}
      <div
        style={{
          padding: '8px 18px',
          borderBottom: '1px solid var(--border-medium)',
          background: 'var(--pos-strip-bg)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '12px',
          flexWrap: 'wrap',
          flexShrink: 0,
        }}
      >
        <div className="pos-segment" style={{ gridTemplateColumns: '1fr 1fr', width: '310px' }}>
          <button
            type="button"
            onClick={() => setTab('list')}
            className={`pos-segment-btn${tab === 'list' ? ' is-active' : ''}`}
          >
            Listado ({quotes.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('new')}
            className={`pos-segment-btn${tab === 'new' ? ' is-active' : ''}`}
          >
            <Plus size={13} /> Nueva Cotización
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '18px', flexWrap: 'wrap', fontSize: '0.78rem' }}>
          <div>
            <span style={{ color: 'var(--text-secondary)' }}>Vigentes: </span>
            <strong className="pos-num" style={{ color: 'var(--pos-accent-text)' }}>{kpis.activeCount}</strong>
          </div>
          <div>
            <span style={{ color: 'var(--text-secondary)' }}>Monto vigente: </span>
            <strong className="pos-num" style={{ color: 'var(--text-primary)' }}>{currency}{kpis.activeTotal.toFixed(2)}</strong>
          </div>
          <div>
            <span style={{ color: 'var(--text-secondary)' }}>Convertidas: </span>
            <strong className="pos-num" style={{ color: 'var(--accent-success)' }}>{kpis.convertedCount}</strong>
          </div>
          <div>
            <span style={{ color: 'var(--text-secondary)' }}>Vencidas: </span>
            <strong className="pos-num" style={{ color: 'var(--accent-warning)' }}>{kpis.expiredCount}</strong>
          </div>
        </div>
      </div>

      {tab === 'list' ? (
        <>
          {/* Filtros superiores */}
          <div
            style={{
              padding: '10px 18px',
              borderBottom: '1px solid var(--border-medium)',
              background: 'var(--pos-surface)',
              display: 'grid',
              gridTemplateColumns: 'minmax(220px, 1.8fr) minmax(175px, 1fr) minmax(150px, 0.85fr) auto',
              gap: '8px',
              alignItems: 'end',
              flexShrink: 0,
            }}
          >
            <div>
              <label className="pos-form-label">Buscar cotización, cliente, RNC o artículo</label>
              <div style={{ position: 'relative' }}>
                <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                <input
                  ref={searchRef}
                  type="text"
                  placeholder="COT-..., nombre del cliente, producto..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pos-input"
                  style={{ paddingLeft: '32px' }}
                />
              </div>
            </div>

            <div>
              <label className="pos-form-label">Estado</label>
              <RadixSelect
                value={statusFilter}
                onValueChange={(v) => setStatusFilter(v as QuoteFilterStatus)}
                options={QUOTE_STATUS_OPTIONS}
                ariaLabel="Estado de cotización"
              />
            </div>

            <div>
              <label className="pos-form-label"><Calendar size={11} /> Fecha exacta</label>
              <input type="date" value={exactDate} onChange={(e) => setExactDate(e.target.value)} className="pos-input pos-num" />
            </div>

            <div>
              {(searchTerm || statusFilter !== 'all' || exactDate) && (
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => {
                    setSearchTerm('');
                    setStatusFilter('all');
                    setExactDate('');
                  }}
                  style={{ height: '33px', padding: '0 12px', fontSize: '0.78rem' }}
                >
                  <RotateCcw size={13} /> Limpiar
                </button>
              )}
            </div>
          </div>

          {/* Maestro-Detalle pegado */}
          <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(300px, 38%) minmax(0, 1fr)' }}>
            {/* Listado izquierdo */}
            <div style={{ borderRight: '1px solid var(--border-medium)', overflowY: 'auto', background: 'var(--pos-surface)' }}>
              {filteredQuotes.length === 0 ? (
                <div style={{ padding: '44px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
                  <ClipboardList size={28} style={{ opacity: 0.3, marginBottom: '8px' }} />
                  <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    No hay cotizaciones registradas
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setTab('new')}
                    style={{ marginTop: '12px', fontSize: '0.8rem' }}
                  >
                    <Plus size={14} /> Crear Cotización
                  </button>
                </div>
              ) : (
                filteredQuotes.map((q) => {
                  const expired = isExpiredQuote(q);
                  const isSel = selectedQuote?.id === q.id;
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => setSelectedQuoteId(q.id)}
                      style={{
                        width: '100%',
                        textAlign: 'left',
                        padding: '12px 16px',
                        border: 'none',
                        borderBottom: '1px solid var(--border-light)',
                        background: isSel ? 'var(--accent-primary-light)' : 'transparent',
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '4px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <span className="pos-num" style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--pos-accent-text)' }}>#{q.id}</span>
                        <span className="pos-num" style={{ fontSize: '0.94rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                          {currency}{(Number(q.total) || 0).toFixed(2)}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {q.client || 'Público General'}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                        <span className="pos-num">{q.date} ({q.items?.length || 0} art.)</span>
                        <span
                          style={{
                            fontWeight: 700,
                            padding: '1px 6px',
                            borderRadius: '4px',
                            background: q.status === 'converted' ? 'var(--accent-success-light)' : expired ? 'var(--accent-warning-light)' : 'var(--bg-elevated)',
                            color: q.status === 'converted' ? 'var(--accent-success)' : expired ? 'var(--accent-warning)' : 'var(--text-secondary)',
                          }}
                        >
                          {q.status === 'converted' ? 'Convertida' : expired ? 'Vencida' : `Válida ${q.validUntil}`}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Detalle derecho */}
            <div style={{ overflowY: 'auto', background: 'var(--pos-panel-bg)', display: 'flex', flexDirection: 'column' }}>
              {!selectedQuote ? (
                <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)', padding: '32px' }}>
                  Selecciona una cotización para ver sus detalles
                </div>
              ) : (
                <>
                  <div
                    style={{
                      padding: '14px 20px',
                      borderBottom: '1px solid var(--border-medium)',
                      background: 'var(--pos-surface)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div className="pos-num" style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--pos-accent-text)' }}>
                        Cotización #{selectedQuote.id} — Emitida {selectedQuote.date} {selectedQuote.time}
                      </div>
                      <h2 style={{ margin: '2px 0 0', fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                        {selectedQuote.client}
                      </h2>
                      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '3px', fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                        {selectedQuote.clientRnc && <span className="pos-num"><FileText size={11} /> {selectedQuote.clientRnc}</span>}
                        {selectedQuote.clientPhone && <span className="pos-num"><Phone size={11} /> {selectedQuote.clientPhone}</span>}
                        {selectedQuote.validUntil && <span className="pos-num"><Calendar size={11} /> Válida hasta {selectedQuote.validUntil}</span>}
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => handleLoadIntoPos(selectedQuote)}
                        style={{ height: '33px', padding: '0 14px', fontSize: '0.8rem' }}
                      >
                        <ShoppingCart size={14} /> Cargar en Punto de Venta
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => printQuoteTicket(selectedQuote, storeInfo)}
                        style={{ height: '33px', padding: '0 12px', fontSize: '0.8rem' }}
                      >
                        <Printer size={14} /> Imprimir
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline"
                        onClick={() => handleDeleteQuote(selectedQuote)}
                        style={{ height: '33px', padding: '0 10px', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)' }}
                        title="Eliminar cotización"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  <div style={{ flex: 1, background: 'var(--pos-surface)' }}>
                    <table className="pos-table">
                      <thead>
                        <tr>
                          <th style={{ paddingLeft: '20px' }}>Producto</th>
                          <th style={{ textAlign: 'center', width: '90px' }}>Cant.</th>
                          <th style={{ textAlign: 'right', width: '115px' }}>Precio Unit.</th>
                          <th style={{ textAlign: 'right', width: '120px', paddingRight: '20px' }}>Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(selectedQuote.items || []).map((it: any, idx: number) => (
                          <tr key={`${it.id || idx}-${idx}`}>
                            <td style={{ padding: '9px 12px 9px 20px', fontWeight: 600, fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                              {it.name}
                            </td>
                            <td className="pos-num" style={{ padding: '9px 12px', textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                              {it.quantity}
                            </td>
                            <td className="pos-num" style={{ padding: '9px 12px', textAlign: 'right', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                              {currency}{(Number(it.price) || 0).toFixed(2)}
                            </td>
                            <td className="pos-num" style={{ padding: '9px 20px 9px 12px', textAlign: 'right', fontSize: '0.84rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                              {currency}{calcLineTotal(it.price, it.quantity, it.discount || 0).toFixed(2)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div
                    style={{
                      padding: '14px 20px',
                      borderTop: '1px solid var(--border-medium)',
                      background: 'var(--pos-strip-bg)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '16px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                      {selectedQuote.note ? `Nota: ${selectedQuote.note}` : `Elaborada por ${selectedQuote.createdBy || 'Caja'}`}
                    </div>
                    <div style={{ display: 'flex', gap: '20px', alignItems: 'baseline' }}>
                      <div className="pos-num" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                        Subtotal: <strong style={{ color: 'var(--text-primary)' }}>{currency}{(Number(selectedQuote.subtotal) || 0).toFixed(2)}</strong>
                      </div>
                      <div className="pos-num" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                        ITBIS: <strong style={{ color: 'var(--text-primary)' }}>{currency}{(Number(selectedQuote.tax) || 0).toFixed(2)}</strong>
                      </div>
                      <div className="pos-num" style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--pos-accent-text)' }}>
                        {currency}{(Number(selectedQuote.total) || 0).toFixed(2)}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </>
      ) : (
        /* PESTAÑA NUEVA COTIZACIÓN (2 columnas pegadas) */
        <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 332px' }}>
          {/* Izquierda: Datos cliente + buscador + tabla */}
          <div style={{ borderRight: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', minHeight: 0, background: 'var(--pos-surface)' }}>
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-medium)', display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: '8px' }}>
              <div style={{ position: 'relative' }}>
                <label className="pos-form-label">Cliente</label>
                <input
                  type="text"
                  placeholder="Público General"
                  value={clientName}
                  onChange={(e) => setClientName(e.target.value)}
                  className="pos-input"
                />
                {customerMatches.length > 0 && (
                  <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 100, background: 'var(--pos-surface)', border: '1px solid var(--border-medium)', borderRadius: '6px', boxShadow: 'var(--shadow-lg)' }}>
                    {customerMatches.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setClientName(c.name);
                          setClientRnc(c.documentId || '');
                          setClientPhone(c.phone || '');
                          setClientAddress(c.address || '');
                        }}
                        style={{ width: '100%', textAlign: 'left', padding: '7px 10px', border: 'none', borderBottom: '1px solid var(--border-light)', background: 'transparent', cursor: 'pointer', color: 'var(--text-primary)', fontSize: '0.82rem' }}
                      >
                        <strong>{c.name}</strong>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label className="pos-form-label">RNC / Cédula</label>
                <input type="text" placeholder="000-0000000-0" value={clientRnc} onChange={(e) => setClientRnc(e.target.value)} className="pos-input pos-num" />
              </div>
              <div>
                <label className="pos-form-label">Teléfono</label>
                <input type="text" placeholder="809-000-0000" value={clientPhone} onChange={(e) => setClientPhone(e.target.value)} className="pos-input pos-num" />
              </div>
              <div>
                <label className="pos-form-label">Dirección</label>
                <input type="text" placeholder="Sector / Dirección" value={clientAddress} onChange={(e) => setClientAddress(e.target.value)} className="pos-input" />
              </div>
            </div>

            <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--border-medium)', position: 'relative' }}>
              <div style={{ position: 'relative' }}>
                <Search size={15} style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', color: 'var(--pos-accent-text)' }} />
                <input
                  type="text"
                  placeholder="Buscar producto por código o nombre para agregar a la cotización..."
                  value={productQuery}
                  onChange={(e) => setProductQuery(e.target.value)}
                  className="pos-input"
                  style={{ paddingLeft: '34px', height: '36px', border: '1.5px solid var(--accent-primary)' }}
                />
              </div>
              {productMatches.length > 0 && (
                <div style={{ position: 'absolute', left: '18px', right: '18px', top: 'calc(100% - 6px)', zIndex: 100, background: 'var(--pos-surface)', border: '1px solid var(--border-medium)', borderRadius: '6px', boxShadow: 'var(--shadow-lg)', maxHeight: '250px', overflowY: 'auto' }}>
                  {productMatches.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => addProductToDraft(p)}
                      style={{ width: '100%', padding: '9px 12px', border: 'none', borderBottom: '1px solid var(--border-light)', background: 'transparent', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: 'var(--text-primary)' }}
                    >
                      <span style={{ fontWeight: 600, fontSize: '0.84rem' }}>{p.name}</span>
                      <span className="pos-num" style={{ fontWeight: 700, color: 'var(--pos-accent-text)' }}>{currency}{(Number(p.price) || 0).toFixed(2)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
              <table className="pos-table">
                <thead>
                  <tr>
                    <th style={{ paddingLeft: '18px' }}>Producto</th>
                    <th style={{ textAlign: 'center', width: '120px' }}>Cantidad</th>
                    <th style={{ textAlign: 'right', width: '120px' }}>Precio Unit.</th>
                    <th style={{ textAlign: 'right', width: '120px' }}>Total</th>
                    <th style={{ width: '48px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {draftItems.map((it) => (
                    <tr key={it.id}>
                      <td style={{ padding: '8px 12px 8px 18px', fontWeight: 600, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{it.name}</td>
                      <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                        <div className="pos-qty-stepper">
                          <button type="button" onClick={() => setDraftItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, quantity: Math.max(1, Number(x.quantity) - 1) } : x)))}><Minus size={11} /></button>
                          <span>{it.quantity}</span>
                          <button type="button" onClick={() => setDraftItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, quantity: Number(x.quantity) + 1 } : x)))}><Plus size={11} /></button>
                        </div>
                      </td>
                      <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                        {currency}{(Number(it.price) || 0).toFixed(2)}
                      </td>
                      <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: 'var(--pos-accent-text)' }}>
                        {currency}{calcLineTotal(it.price, it.quantity, it.discount || 0).toFixed(2)}
                      </td>
                      <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                        <button type="button" onClick={() => setDraftItems((prev) => prev.filter((x) => x.id !== it.id))} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--accent-danger)' }}>
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {draftItems.length === 0 && (
                <div className="pos-cart-empty">
                  <ClipboardList size={28} style={{ opacity: 0.28, marginBottom: '8px' }} />
                  <p style={{ margin: 0, fontSize: '0.86rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Agrega productos para armar la cotización</p>
                </div>
              )}
            </div>
          </div>

          {/* Derecha: Resumen y guardado */}
          <aside style={{ background: 'var(--pos-panel-bg)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-medium)', fontSize: '0.9rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              Resumen de Cotización
            </div>
            <div style={{ padding: '14px 18px', flex: 1, display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label className="pos-form-label">Vigencia (días)</label>
                <input type="number" min="1" max="365" value={validDays} onChange={(e) => setValidDays(Math.max(1, parseInt(e.target.value, 10) || 15))} className="pos-input pos-num" />
              </div>
              <div>
                <label className="pos-form-label">Nota / Condiciones</label>
                <textarea
                  rows={3}
                  value={quoteNote}
                  onChange={(e) => setQuoteNote(e.target.value)}
                  placeholder="Tiempo de entrega, garantía, observaciones..."
                  style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--pos-input-bg)', color: 'var(--text-primary)', fontSize: '0.82rem', resize: 'vertical' }}
                />
              </div>
              <div style={{ borderTop: '1px solid var(--border-light)', paddingTop: '12px', display: 'flex', flexDirection: 'column', gap: '7px', fontSize: '0.85rem' }}>
                <div className="flex-between">
                  <span style={{ color: 'var(--text-secondary)' }}>Subtotal</span>
                  <strong className="pos-num" style={{ color: 'var(--text-primary)' }}>{currency}{draftSubtotal.toFixed(2)}</strong>
                </div>
                <div className="flex-between">
                  <span style={{ color: 'var(--text-secondary)' }}>ITBIS</span>
                  <strong className="pos-num" style={{ color: 'var(--text-primary)' }}>{currency}{draftTax.toFixed(2)}</strong>
                </div>
                <div className="flex-between" style={{ paddingTop: '10px', borderTop: '1px solid var(--border-medium)', alignItems: 'baseline' }}>
                  <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Total</span>
                  <span className="pos-num" style={{ fontSize: '1.65rem', fontWeight: 800, color: 'var(--pos-accent-text)' }}>
                    {currency}{draftTotal.toFixed(2)}
                  </span>
                </div>
              </div>
            </div>
            <div style={{ padding: '14px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--pos-surface)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <button type="button" className="btn btn-primary" disabled={draftItems.length === 0 || isSaving} onClick={() => handleSaveNewQuote(true)} style={{ width: '100%', height: '40px' }}>
                <Printer size={15} /> Guardar e Imprimir
              </button>
              <button type="button" className="btn btn-outline" disabled={draftItems.length === 0 || isSaving} onClick={() => handleSaveNewQuote(false)} style={{ width: '100%', height: '38px' }}>
                <CheckCircle2 size={15} /> Solo Guardar
              </button>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
};

export default Quotes;

