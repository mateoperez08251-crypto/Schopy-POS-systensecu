import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Search,
  Building2,
  PackagePlus,
  FileText,
  Trash2,
  Save,
  Calendar,
  Truck,
  User,
  StickyNote,
  Printer,
  X,
} from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { useAuth } from '../context/AuthContext';
import { addReceivingLocal } from '../firebase/localReceivingsService';
import { updateInventoryItem, adjustInventoryStock } from '../firebase/inventoryService';
import { logAuditEvent } from '../firebase/auditService';
import { saveExportedFileToDisk } from '../services/diskStorage';
import { filterSuppliers } from '../utils/suppliers';
import { smartSearch, isBarcodeLikeQuery, findExactBarcodeMatch } from '../utils/searchEngine';
import { addMoney, divMoney, mulMoney, roundMoney, roundQty } from '../utils/money';
import { toDayKey } from '../utils/dateRanges';
import { addPdfHeaderLogo } from '../utils/storeLogo';
import RadixSelect from '../components/ui/RadixSelect';

const PAYMENT_METHOD_OPTIONS = [
  { value: 'Efectivo', label: 'Efectivo' },
  { value: 'Transferencia', label: 'Transferencia' },
  { value: 'Tarjeta', label: 'Tarjeta' },
  { value: 'Cheque', label: 'Cheque' },
  { value: 'Crédito Proveedor', label: 'Crédito Proveedor' },
];

const ENTRY_TYPE_OPTIONS = [
  { value: 'unit', label: 'Unidades' },
  { value: 'package', label: 'Cajas / Paq.' },
];

interface ReceivingLineItem {
  id: string;
  name: string;
  code?: string;
  sku?: string;
  stock?: number;
  costPrice?: number;
  price?: number;
  quantity: number;
  cost: number;
  salePrice: number;
  entryType: 'unit' | 'package';
  unitsPerPackage: number;
}

const NewReceiving = ({
  inventory,
  setInventory,
  suppliers,
  showToast,
}: {
  inventory: any[];
  setInventory: (inv: any[]) => void;
  suppliers: any[];
  showToast?: (m: string, t?: 'success' | 'error' | 'info') => void;
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { userData, companyId, currentUser } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const currency = userData?.currency || '$';

  // Formulario completo de recepción
  const [supplierSearch, setSupplierSearch] = useState('');
  const [selectedSupplier, setSelectedSupplier] = useState<any>(null);
  const [showSupplierDropdown, setShowSupplierDropdown] = useState(false);
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [supplierNcf, setSupplierNcf] = useState('');
  const [entryDate, setEntryDate] = useState(() => toDayKey(new Date()));
  const [condition, setCondition] = useState<'Contado' | 'Crédito'>('Contado');
  const [paymentMethod, setPaymentMethod] = useState('Efectivo');
  const [freightCost, setFreightCost] = useState('');
  const [receivedBy, setReceivedBy] = useState(() => currentUser?.name || userData?.name || 'Admin');
  const [orderNotes, setOrderNotes] = useState('');
  const [generatePdf, setGeneratePdf] = useState(true);

  const [productSearch, setProductSearch] = useState('');
  const [showProductDropdown, setShowProductDropdown] = useState(false);
  const productSearchRef = useRef<HTMLInputElement>(null);
  const supplierSearchRef = useRef<HTMLInputElement>(null);

  const [items, setItems] = useState<ReceivingLineItem[]>([]);
  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        productSearchRef.current?.focus();
        return;
      }
      if (e.key !== 'Escape') return;
      if (productSearch.trim() !== '' || showProductDropdown) {
        e.preventDefault();
        setProductSearch('');
        setShowProductDropdown(false);
        productSearchRef.current?.focus();
      } else if (supplierSearch.trim() !== '' || showSupplierDropdown) {
        e.preventDefault();
        setSupplierSearch('');
        setShowSupplierDropdown(false);
        supplierSearchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [productSearch, showProductDropdown, supplierSearch, showSupplierDropdown]);

  useEffect(() => {
    const state = location.state as any;
    if (!state) return;
    if (state.supplier) {
      setSelectedSupplier(state.supplier);
      setSupplierSearch(state.supplier.name || '');
    }
    if (Array.isArray(state.itemsToOrder) && state.itemsToOrder.length > 0) {
      const formattedItems: ReceivingLineItem[] = state.itemsToOrder.map((item: any) => ({
        id: item.id,
        name: item.name,
        code: item.code || item.sku || '',
        stock: Number(item.stock) || 0,
        costPrice: Number(item.costPrice) || 0,
        price: Number(item.price) || 0,
        quantity: Number(item.orderQuantity) || 1,
        cost: roundMoney(item.costPrice || 0),
        salePrice: roundMoney(item.price || 0),
        entryType: 'unit',
        unitsPerPackage: 1,
      }));
      setItems(formattedItems);
    }
  }, [location.state]);

  const filteredSuppliers = useMemo(
    () => filterSuppliers(suppliers, supplierSearch).slice(0, 8),
    [suppliers, supplierSearch]
  );

  const filteredProducts = useMemo(() => {
    if (!productSearch.trim()) return [];
    return smartSearch(inventory, productSearch, ['name', 'code', 'referenceCode', 'category']).slice(0, 12);
  }, [inventory, productSearch]);

  const handleSelectSupplier = (supplier: any) => {
    setSelectedSupplier(supplier);
    setSupplierSearch(supplier.name || '');
    setShowSupplierDropdown(false);
  };

  const handleSelectProduct = (product: any) => {
    setItems((prev) => {
      const existing = prev.find((item) => item.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.id === product.id ? { ...item, quantity: roundQty(item.quantity + 1) } : item
        );
      }
      return [
        ...prev,
        {
          id: product.id,
          name: product.name,
          code: product.code || product.sku || '',
          stock: Number(product.stock) || 0,
          costPrice: Number(product.costPrice) || 0,
          price: Number(product.price) || 0,
          quantity: 1,
          cost: roundMoney(product.costPrice || 0),
          salePrice: roundMoney(product.price || 0),
          entryType: 'unit',
          unitsPerPackage: 1,
        },
      ];
    });
    setProductSearch('');
    setShowProductDropdown(false);
    setTimeout(() => productSearchRef.current?.focus(), 0);
  };

  const updateItem = (id: string, field: keyof ReceivingLineItem, value: any) => {
    setItems((prev) => prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)));
  };

  const removeItem = (id: string) => {
    setItems((prev) => prev.filter((item) => item.id !== id));
  };

  const subtotalCost = useMemo(
    () => addMoney(...items.map((item) => mulMoney(item.quantity, item.cost))),
    [items]
  );
  const freightVal = useMemo(() => {
    const parsed = parseFloat(freightCost);
    return Number.isFinite(parsed) && parsed > 0 ? roundMoney(parsed) : 0;
  }, [freightCost]);
  const grandTotalCost = addMoney(subtotalCost, freightVal);

  const totalUnitsToAdd = useMemo(
    () =>
      roundQty(
        items.reduce(
          (acc, it) =>
            acc + (it.entryType === 'package' ? Number(it.quantity) * (Number(it.unitsPerPackage) || 1) : Number(it.quantity)),
          0
        )
      ),
    [items]
  );

  const resolvedSupplierName = selectedSupplier?.name || supplierSearch.trim();

  const handleSave = async () => {
    if (savingRef.current) return;
    if (!resolvedSupplierName) {
      showToast?.('Selecciona o escribe el nombre del proveedor.', 'error');
      supplierSearchRef.current?.focus();
      return;
    }
    if (items.length === 0) {
      showToast?.('Agrega al menos un producto a la entrada.', 'error');
      productSearchRef.current?.focus();
      return;
    }

    savingRef.current = true;
    setIsSaving(true);
    try {
      const updatedInventory = [...inventory];
      for (const receivedItem of items) {
        const invIndex = updatedInventory.findIndex((i) => i.id === receivedItem.id);
        if (invIndex !== -1) {
          const invProduct = updatedInventory[invIndex];
          const isPackage = receivedItem.entryType === 'package';
          const unitsPerPkg = Math.max(1, Number(receivedItem.unitsPerPackage) || 1);
          const addedUnits = roundQty(isPackage ? receivedItem.quantity * unitsPerPkg : receivedItem.quantity);
          const unitCost = isPackage ? divMoney(receivedItem.cost, unitsPerPkg) : roundMoney(receivedItem.cost);

          const updatesPayload: Record<string, any> = {
            costPrice: unitCost,
            supplier: resolvedSupplierName,
          };
          if (receivedItem.salePrice > 0 && receivedItem.salePrice !== roundMoney(invProduct.price || 0)) {
            updatesPayload.price = roundMoney(receivedItem.salePrice);
          }

          updatedInventory[invIndex] = {
            ...invProduct,
            ...updatesPayload,
            stock: roundQty((Number(invProduct.stock) || 0) + addedUnits),
          };

          await updateInventoryItem(invProduct.id, updatesPayload);
          await adjustInventoryStock(invProduct.id, addedUnits);
        }
      }
      setInventory(updatedInventory);

      const receivingRecord = await addReceivingLocal(effectiveCompanyId, {
        date: entryDate ? `${entryDate}T${new Date().toTimeString().slice(0, 8)}` : new Date().toISOString(),
        supplier: resolvedSupplierName,
        supplierRnc: selectedSupplier?.rnc || '',
        invoiceNumber: invoiceNumber.trim(),
        supplierNcf: supplierNcf.trim(),
        condition,
        paymentMethod: condition === 'Crédito' ? 'Crédito Proveedor' : paymentMethod,
        freightCost: freightVal,
        items: items.length,
        totalUnits: totalUnitsToAdd,
        totalCost: grandTotalCost,
        user: receivedBy.trim() || userData?.name || 'Admin',
        notes: orderNotes.trim(),
        receivedItems: items,
      });

      if (currentUser && effectiveCompanyId) {
        logAuditEvent(
          effectiveCompanyId,
          currentUser.uid || currentUser.id,
          receivedBy.trim() || userData?.name || 'Admin',
          'Entrada de Mercancía',
          `Entrada #${receivingRecord.id.slice(-6)} de ${resolvedSupplierName}${invoiceNumber ? ` (Doc: ${invoiceNumber})` : ''}: ${items.length} línea(s), ${totalUnitsToAdd} uds, total ${currency}${grandTotalCost.toFixed(2)}.`,
          'info'
        );
      }

      if (generatePdf) {
        const doc = new jsPDF();
        await addPdfHeaderLogo(doc, userData?.logoUrl, 14, 10, 18, 18);

        doc.setTextColor(20, 25, 35);
        doc.setFontSize(17);
        doc.setFont('helvetica', 'bold');
        doc.text(userData?.companyName || 'SCHOPY POS', 36, 18);

        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.text('COMPROBANTE DE ENTRADA DE MERCANCÍA', 196, 18, { align: 'right' });

        doc.setFont('helvetica', 'normal');
        doc.text(`Fecha de entrada: ${entryDate}`, 14, 34);
        doc.text(`Condición: ${condition} (${condition === 'Crédito' ? 'Crédito Proveedor' : paymentMethod})`, 196, 34, { align: 'right' });

        doc.setDrawColor(180, 190, 204);
        doc.setLineWidth(0.4);
        doc.line(14, 38, 196, 38);

        doc.setFontSize(10);
        doc.setFont('helvetica', 'bold');
        doc.text(`Proveedor: ${resolvedSupplierName}`, 14, 46);
        doc.setFont('helvetica', 'normal');
        doc.text(`RNC: ${selectedSupplier?.rnc || 'N/A'}`, 14, 52);
        doc.text(`Factura / Conduce: ${invoiceNumber.trim() || 'N/A'}`, 120, 46);
        doc.text(`NCF Proveedor: ${supplierNcf.trim() || 'N/A'}`, 120, 52);
        doc.text(`Recibido por: ${receivedBy.trim() || 'Admin'}`, 14, 58);
        if (orderNotes.trim()) {
          doc.text(`Notas: ${orderNotes.trim()}`, 14, 64);
        }

        const tableData = items.map((item) => {
          const isPkg = item.entryType === 'package';
          const qtyTxt = isPkg ? `${item.quantity} Cajas (${item.quantity * item.unitsPerPackage} u.)` : `${item.quantity} Uds.`;
          return [
            item.code || 'N/A',
            item.name,
            qtyTxt,
            `${currency}${item.cost.toFixed(2)}`,
            `${currency}${mulMoney(item.quantity, item.cost).toFixed(2)}`,
          ];
        });

        autoTable(doc, {
          startY: orderNotes.trim() ? 70 : 64,
          head: [['Código', 'Producto', 'Cantidad', 'Costo Unit.', 'Total']],
          body: tableData,
          theme: 'plain',
          headStyles: { textColor: 20, fontStyle: 'bold', lineWidth: { bottom: 0.4 }, lineColor: 150 },
          styles: { fontSize: 9.5, cellPadding: 3.5, textColor: 20 },
          columnStyles: {
            0: { cellWidth: 28 },
            2: { halign: 'center', cellWidth: 34 },
            3: { halign: 'right', cellWidth: 30 },
            4: { halign: 'right', cellWidth: 32 },
          },
        });

        const finalY = (doc as any).lastAutoTable?.finalY || 100;
        doc.setFontSize(10);
        doc.text(`Subtotal Mercancía: ${currency}${subtotalCost.toFixed(2)}`, 196, finalY + 10, { align: 'right' });
        if (freightVal > 0) {
          doc.text(`Flete / Envío: ${currency}${freightVal.toFixed(2)}`, 196, finalY + 16, { align: 'right' });
        }
        doc.setFontSize(13);
        doc.setFont('helvetica', 'bold');
        doc.text(`COSTO TOTAL: ${currency}${grandTotalCost.toFixed(2)}`, 196, finalY + (freightVal > 0 ? 24 : 18), { align: 'right' });

        const pdfBytes = doc.output('arraybuffer');
        const pdfName = `Entrada_${entryDate}_${receivingRecord.id.slice(-6)}.pdf`;
        await saveExportedFileToDisk('Reportes_PDF', pdfName, pdfBytes, 'application/pdf');
      }

      showToast?.('Entrada registrada y stock actualizado en SQLite.', 'success');
      navigate('/receivings');
    } catch (error: any) {
      console.error('Error guardando la entrada:', error);
      showToast?.(error?.message || 'Error al guardar la entrada de mercancía.', 'error');
    } finally {
      savingRef.current = false;
      setIsSaving(false);
    }
  };

  return (
    <div className="module-flush">
      {/* Barra operativa superior al ras */}
      <div
        style={{
          padding: '7px 18px',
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
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button
            type="button"
            onClick={() => navigate('/receivings')}
            className="btn btn-outline"
            style={{ height: '30px', padding: '0 10px', fontSize: '0.76rem' }}
          >
            <ArrowLeft size={14} /> Historial de Entradas
          </button>
          <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
            F2 Buscar producto / ESC Limpiar
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setItems([])}
              className="btn btn-outline"
              style={{ height: '30px', padding: '0 10px', fontSize: '0.76rem', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)' }}
            >
              <Trash2 size={13} /> Vaciar lista
            </button>
          )}
        </div>
      </div>

      {/* Área principal de 2 columnas pegadas */}
      <div style={{ flex: 1, minHeight: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 332px' }}>
        {/* COLUMNA IZQUIERDA: Formulario completo + buscador + tabla */}
        <div style={{ borderRight: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', minHeight: 0, background: 'var(--pos-surface)' }}>
          {/* Formulario completo de recepción */}
          <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', flexDirection: 'column', gap: '8px', flexShrink: 0, position: 'relative', zIndex: 80 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 1.5fr) minmax(115px, 0.9fr) minmax(120px, 0.95fr) minmax(125px, 0.85fr)', gap: '8px', alignItems: 'end' }}>
              <div style={{ position: 'relative' }}>
                <label className="pos-form-label">
                  <Building2 size={11} /> Proveedor *
                </label>
                <input
                  ref={supplierSearchRef}
                  type="text"
                  placeholder="Buscar o escribir proveedor..."
                  value={supplierSearch}
                  onChange={(e) => {
                    setSupplierSearch(e.target.value);
                    if (selectedSupplier && e.target.value !== selectedSupplier.name) {
                      setSelectedSupplier(null);
                    }
                    setShowSupplierDropdown(true);
                  }}
                  onFocus={() => setShowSupplierDropdown(true)}
                  onBlur={() => setTimeout(() => setShowSupplierDropdown(false), 180)}
                  className="pos-input"
                  style={{ borderColor: !resolvedSupplierName ? 'var(--accent-primary)' : 'var(--border-medium)' }}
                />
                {showSupplierDropdown && filteredSuppliers.length > 0 && (
                  <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 120, background: 'var(--pos-surface)', border: '1px solid var(--border-medium)', borderRadius: '7px', boxShadow: 'var(--shadow-lg)', maxHeight: '240px', overflowY: 'auto' }}>
                    {filteredSuppliers.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectSupplier(s);
                        }}
                        style={{ width: '100%', textAlign: 'left', padding: '8px 12px', border: 'none', borderBottom: '1px solid var(--border-light)', background: 'transparent', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                      >
                        <span style={{ fontWeight: 600, fontSize: '0.83rem', color: 'var(--text-primary)' }}>{s.name}</span>
                        <span className="pos-num" style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>{s.rnc || s.phone || ''}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <label className="pos-form-label"><FileText size={11} /> Factura / Conduce #</label>
                <input
                  type="text"
                  placeholder="Ej. FAC-00482"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  className="pos-input pos-num"
                />
              </div>

              <div>
                <label className="pos-form-label">NCF Proveedor</label>
                <input
                  type="text"
                  placeholder="Ej. B0100001234"
                  value={supplierNcf}
                  onChange={(e) => setSupplierNcf(e.target.value.toUpperCase())}
                  className="pos-input pos-num"
                />
              </div>

              <div>
                <label className="pos-form-label"><Calendar size={11} /> Fecha de entrada</label>
                <input
                  type="date"
                  value={entryDate}
                  onChange={(e) => setEntryDate(e.target.value)}
                  className="pos-input pos-num"
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(115px, 0.9fr) minmax(125px, 1fr) minmax(78px, 0.65fr) minmax(105px, 0.85fr) minmax(110px, 1.15fr)', gap: '8px', alignItems: 'end' }}>
              <div>
                <label className="pos-form-label">Condición de compra</label>
                <div className="pos-segment" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <button
                    type="button"
                    onClick={() => setCondition('Contado')}
                    className={`pos-segment-btn${condition === 'Contado' ? ' is-active' : ''}`}
                  >
                    Contado
                  </button>
                  <button
                    type="button"
                    onClick={() => setCondition('Crédito')}
                    className={`pos-segment-btn${condition === 'Crédito' ? ' is-active-credit' : ''}`}
                  >
                    Crédito
                  </button>
                </div>
              </div>

              <div>
                <label className="pos-form-label">Método de pago</label>
                <RadixSelect
                  value={condition === 'Crédito' ? 'Crédito Proveedor' : paymentMethod}
                  onValueChange={setPaymentMethod}
                  disabled={condition === 'Crédito'}
                  options={PAYMENT_METHOD_OPTIONS}
                  ariaLabel="Método de pago de la compra"
                />
              </div>

              <div>
                <label className="pos-form-label"><Truck size={11} /> Flete ({currency})</label>
                <input
                  type="text"
                  placeholder="0.00"
                  value={freightCost}
                  onChange={(e) => setFreightCost(e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.'))}
                  className="pos-input pos-num"
                />
              </div>

              <div>
                <label className="pos-form-label"><User size={11} /> Recibido por</label>
                <input
                  type="text"
                  value={receivedBy}
                  onChange={(e) => setReceivedBy(e.target.value)}
                  className="pos-input"
                />
              </div>

              <div>
                <label className="pos-form-label"><StickyNote size={11} /> Nota / Observación</label>
                <input
                  type="text"
                  placeholder="Devoluciones, bultos, novedades..."
                  value={orderNotes}
                  onChange={(e) => setOrderNotes(e.target.value)}
                  className="pos-input"
                />
              </div>
            </div>

            {selectedSupplier && (
              <div style={{ paddingTop: '6px', borderTop: '1px solid var(--border-light)', display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                <span>Proveedor registrado: <strong style={{ color: 'var(--text-primary)' }}>{selectedSupplier.name}</strong></span>
                {selectedSupplier.rnc && <span className="pos-num">RNC: <strong style={{ color: 'var(--text-primary)' }}>{selectedSupplier.rnc}</strong></span>}
                {selectedSupplier.contact && <span>Contacto: <strong style={{ color: 'var(--text-primary)' }}>{selectedSupplier.contact}</strong></span>}
                {selectedSupplier.phone && <span className="pos-num">Tel: <strong style={{ color: 'var(--text-primary)' }}>{selectedSupplier.phone}</strong></span>}
              </div>
            )}
          </div>

          {/* Barra de búsqueda de productos pegada directamente encima de la tabla */}
          <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--border-medium)', position: 'relative', zIndex: 70, flexShrink: 0, background: 'var(--pos-surface)' }}>
            <div style={{ position: 'relative' }}>
              <Search size={15} style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', color: 'var(--pos-accent-text)' }} />
              <input
                ref={productSearchRef}
                type="text"
                placeholder="Escanear código de barra o buscar producto por nombre / SKU para ingresar stock..."
                value={productSearch}
                onChange={(e) => {
                  setProductSearch(e.target.value);
                  setShowProductDropdown(true);
                }}
                onFocus={() => setShowProductDropdown(true)}
                onBlur={() => setTimeout(() => setShowProductDropdown(false), 180)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && productSearch.trim() !== '') {
                    e.preventDefault();
                    const trimmed = productSearch.trim();
                    if (filteredProducts.length > 0) {
                      if (isBarcodeLikeQuery(trimmed)) {
                        const exact = findExactBarcodeMatch(filteredProducts, trimmed);
                        if (exact) handleSelectProduct(exact);
                        else if (filteredProducts.length === 1) handleSelectProduct(filteredProducts[0]);
                        else showToast?.(`Código "${trimmed}" no coincide exactamente.`, 'error');
                      } else {
                        handleSelectProduct(filteredProducts[0]);
                      }
                    } else {
                      showToast?.(`Producto "${trimmed}" no encontrado.`, 'error');
                    }
                  }
                }}
                className="pos-input"
                style={{ height: '36px', paddingLeft: '34px', paddingRight: productSearch ? '64px' : '12px', border: '1.5px solid var(--accent-primary)', fontSize: '0.86rem' }}
              />
              {productSearch && (
                <button
                  type="button"
                  onClick={() => {
                    setProductSearch('');
                    productSearchRef.current?.focus();
                  }}
                  style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', background: 'var(--pos-strip-bg)', border: '1px solid var(--border-medium)', borderRadius: '4px', padding: '2px 6px', cursor: 'pointer', color: 'var(--text-secondary)', fontSize: '0.68rem', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '3px' }}
                >
                  <X size={11} /> ESC
                </button>
              )}

              {showProductDropdown && productSearch.trim() !== '' && (
                <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, right: 0, zIndex: 120, background: 'var(--pos-surface)', border: '1px solid var(--border-medium)', borderRadius: '7px', boxShadow: 'var(--shadow-lg)', maxHeight: '270px', overflowY: 'auto' }}>
                  {filteredProducts.length > 0 ? (
                    filteredProducts.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          handleSelectProduct(p);
                        }}
                        style={{ width: '100%', textAlign: 'left', padding: '9px 14px', border: 'none', borderBottom: '1px solid var(--border-light)', background: 'transparent', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-primary)' }}>{p.name}</div>
                          <div className="pos-num" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                            SKU: {p.code || 'N/A'} — Stock actual: <strong>{p.stock || 0}</strong>
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0 }}>
                          <div className="pos-num" style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--pos-accent-text)' }}>
                            Costo: {currency}{(Number(p.costPrice) || 0).toFixed(2)}
                          </div>
                          <div className="pos-num" style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                            Venta: {currency}{(Number(p.price) || 0).toFixed(2)}
                          </div>
                        </div>
                      </button>
                    ))
                  ) : (
                    <div style={{ padding: '14px', textAlign: 'center', fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                      No se encontraron productos en el inventario
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Tabla de artículos recibidos */}
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
            <table className="pos-table">
              <thead>
                <tr>
                  <th style={{ paddingLeft: '18px' }}>Producto</th>
                  <th style={{ width: '84px', textAlign: 'center' }}>Cantidad</th>
                  <th style={{ width: '165px' }}>Presentación</th>
                  <th style={{ width: '110px', textAlign: 'right' }}>Costo ({currency})</th>
                  <th style={{ width: '110px', textAlign: 'right' }}>P. Venta ({currency})</th>
                  <th style={{ width: '110px', textAlign: 'right' }}>Subtotal</th>
                  <th style={{ width: '42px', paddingRight: '12px' }}></th>
                </tr>
              </thead>
              {items.length > 0 && (
                <tbody>
                  {items.map((item) => {
                    const isPkg = item.entryType === 'package';
                    const addedUnits = roundQty(isPkg ? item.quantity * item.unitsPerPackage : item.quantity);
                    const nextStock = roundQty((Number(item.stock) || 0) + addedUnits);
                    const unitCost = isPkg ? divMoney(item.cost, Math.max(1, item.unitsPerPackage)) : item.cost;
                    const marginPct = item.salePrice > 0 && unitCost > 0
                      ? Math.round(((item.salePrice - unitCost) / item.salePrice) * 100)
                      : null;

                    return (
                      <tr key={item.id}>
                        <td style={{ padding: '8px 10px 8px 18px' }}>
                          <div style={{ fontWeight: 700, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{item.name}</div>
                          <div className="pos-num" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                            {item.code || 'Sin SKU'} — Stock: {item.stock || 0} → <strong style={{ color: 'var(--accent-success)' }}>{nextStock}</strong>
                            {marginPct !== null && ` — Margen ${marginPct}%`}
                          </div>
                        </td>
                        <td style={{ padding: '8px 6px', textAlign: 'center' }}>
                          <input
                            type="number"
                            min="1"
                            step="1"
                            onWheel={(e) => e.currentTarget.blur()}
                            value={item.quantity}
                            onChange={(e) => updateItem(item.id, 'quantity', Math.max(1, parseFloat(e.target.value) || 1))}
                            className="pos-input pos-num"
                            style={{ textAlign: 'center', fontWeight: 700, height: '30px', padding: '0 6px' }}
                          />
                        </td>
                        <td style={{ padding: '8px 6px' }}>
                          <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                            <div style={{ flex: 1 }}>
                              <RadixSelect
                                value={item.entryType}
                                onValueChange={(v) => updateItem(item.id, 'entryType', v as 'unit' | 'package')}
                                options={ENTRY_TYPE_OPTIONS}
                                style={{ height: '30px', fontSize: '0.76rem' }}
                              />
                            </div>
                            {isPkg && (
                              <input
                                type="number"
                                min="1"
                                title="Unidades por caja"
                                onWheel={(e) => e.currentTarget.blur()}
                                value={item.unitsPerPackage}
                                onChange={(e) => updateItem(item.id, 'unitsPerPackage', Math.max(1, parseInt(e.target.value, 10) || 1))}
                                className="pos-input pos-num"
                                style={{ width: '48px', height: '30px', textAlign: 'center', padding: '0 4px', fontWeight: 700 }}
                              />
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '8px 6px' }}>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            onWheel={(e) => e.currentTarget.blur()}
                            value={item.cost}
                            onChange={(e) => updateItem(item.id, 'cost', Math.max(0, parseFloat(e.target.value) || 0))}
                            className="pos-input pos-num"
                            style={{ textAlign: 'right', fontWeight: 700, height: '30px', padding: '0 8px' }}
                          />
                        </td>
                        <td style={{ padding: '8px 6px' }}>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            onWheel={(e) => e.currentTarget.blur()}
                            value={item.salePrice}
                            onChange={(e) => updateItem(item.id, 'salePrice', Math.max(0, parseFloat(e.target.value) || 0))}
                            className="pos-input pos-num"
                            style={{ textAlign: 'right', fontWeight: 600, height: '30px', padding: '0 8px' }}
                          />
                        </td>
                        <td className="pos-num" style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, fontSize: '0.86rem', color: 'var(--pos-accent-text)' }}>
                          {currency}{mulMoney(item.quantity, item.cost).toFixed(2)}
                        </td>
                        <td style={{ padding: '8px 12px 8px 4px', textAlign: 'center' }}>
                          <button
                            type="button"
                            onClick={() => removeItem(item.id)}
                            title="Quitar producto"
                            style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--accent-danger)', padding: '4px' }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              )}
            </table>

            {items.length === 0 && (
              <div className="pos-cart-empty">
                <PackagePlus size={30} style={{ opacity: 0.28, marginBottom: '8px' }} />
                <p style={{ margin: '0 0 4px', fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                  No hay productos en esta entrada
                </p>
                <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  Escanea un código de barras o presiona F2 para buscar y agregar mercancía.
                </p>
              </div>
            )}
          </div>
        </div>

        {/* COLUMNA DERECHA: Resumen de Entrada */}
        <aside style={{ background: 'var(--pos-panel-bg)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0, fontSize: '0.9rem', fontWeight: 800, color: 'var(--text-primary)' }}>Resumen de Entrada</h2>
            <span className="pos-num" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              {items.length} {items.length === 1 ? 'línea' : 'líneas'}
            </span>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.81rem' }}>
              <div className="flex-between" style={{ gap: '8px' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Proveedor</span>
                <strong style={{ color: resolvedSupplierName ? 'var(--text-primary)' : 'var(--accent-warning)', textAlign: 'right' }}>
                  {resolvedSupplierName || 'Sin seleccionar'}
                </strong>
              </div>
              {invoiceNumber.trim() && (
                <div className="flex-between">
                  <span style={{ color: 'var(--text-secondary)' }}>Documento</span>
                  <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{invoiceNumber}</span>
                </div>
              )}
              <div className="flex-between">
                <span style={{ color: 'var(--text-secondary)' }}>Condición</span>
                <strong style={{ color: condition === 'Crédito' ? 'var(--pos-credit-text)' : 'var(--text-primary)' }}>
                  {condition}
                </strong>
              </div>
              <div className="flex-between">
                <span style={{ color: 'var(--text-secondary)' }}>Fecha</span>
                <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{entryDate}</span>
              </div>
              <div className="flex-between">
                <span style={{ color: 'var(--text-secondary)' }}>Unidades a ingresar</span>
                <strong className="pos-num" style={{ color: 'var(--accent-success)' }}>+{totalUnitsToAdd} uds.</strong>
              </div>
            </div>

            <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.85rem' }}>
              <div className="flex-between">
                <span style={{ color: 'var(--text-secondary)' }}>Subtotal mercancía</span>
                <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currency}{subtotalCost.toFixed(2)}</span>
              </div>
              {freightVal > 0 && (
                <div className="flex-between">
                  <span style={{ color: 'var(--text-secondary)' }}>Flete / Envío</span>
                  <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currency}{freightVal.toFixed(2)}</span>
                </div>
              )}
              <div className="flex-between" style={{ paddingTop: '10px', borderTop: '1px solid var(--border-medium)', alignItems: 'baseline' }}>
                <span style={{ fontSize: '0.96rem', fontWeight: 700, color: 'var(--text-primary)' }}>Costo Total</span>
                <span className="pos-num" style={{ fontSize: '1.8rem', fontWeight: 800, color: 'var(--pos-accent-text)', lineHeight: 1.05 }}>
                  {currency}{grandTotalCost.toFixed(2)}
                </span>
              </div>
            </div>

            <div style={{ padding: '12px 18px' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={generatePdf}
                  onChange={(e) => setGeneratePdf(e.target.checked)}
                />
                <Printer size={14} /> Guardar comprobante PDF al registrar
              </label>
            </div>
          </div>

          <div style={{ padding: '14px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--pos-surface)' }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={handleSave}
              disabled={isSaving || items.length === 0 || !resolvedSupplierName}
              style={{ width: '100%', height: '44px', fontSize: '0.95rem', fontWeight: 800 }}
            >
              <Save size={16} /> {isSaving ? 'Registrando...' : 'Registrar Entrada'}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};

export default NewReceiving;
