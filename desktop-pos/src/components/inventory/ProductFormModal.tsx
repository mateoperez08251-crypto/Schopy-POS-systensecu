import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X, Save, Barcode, RefreshCw } from 'lucide-react';
import SupplierSelect from '../suppliers/SupplierSelect';
import { generateUniqueBarcode } from '../../utils/barcodeUtils';
import { createScanDetector, classifyScannedPayload, extractProductNameFromQr } from '../../utils/scanDetector';
import { useBusiness } from '../../context/BusinessContext';
import { getCategoriesStorageKey, predictCategory, UNIT_OF_MEASURE_OPTIONS } from '../../config/businessTypes';

export interface Product {
  id?: string;
  name: string;
  code: string;
  referenceCode?: string;
  category: string;
  supplier: string;
  price: number | ''; // Permite vacío
  priceFrequent: number | '';
  priceWholesale: number | '';
  costPrice: number | '';
  stock: number | '';
  minStock: number | '';
  expirationDate?: string;
  batchNumber?: string;
  activeIngredient?: string;
  requiresPrescription?: boolean;
  vehicleCompatibility?: string;
  brand?: string;
  imeiSerial?: string;
  warrantyDays?: number | '';
  size?: string;
  color?: string;
  unitOfMeasure?: string;
  location?: string;
  imageUrl?: string;
  unitsPerPackage?: number | '';
}

interface ProductFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (product: any) => Promise<boolean | void> | boolean | void;
  initialData?: Product | null;
  suppliers?: any[];
  existingCodes?: string[];
  onOpenBarcodeModal?: (productDraft: any) => void;
}

const ProductFormModal: React.FC<ProductFormModalProps> = ({ isOpen, onClose, onSave, initialData, suppliers = [], existingCodes = [], onOpenBarcodeModal }) => {
  const { config, hasFeature } = useBusiness();
  const categoriesKey = getCategoriesStorageKey(config.id);
  const productLabel = config.labels.product;
  const [isCategoryOpen, setIsCategoryOpen] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);
  const [newCategory, setNewCategory] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [formData, setFormData] = useState<Product>({
    name: '',
    code: '',
    referenceCode: '',
    category: config.defaultCategories[0],
    supplier: '',
    price: '',
    priceFrequent: '',
    priceWholesale: '',
    costPrice: '',
    stock: '',
    minStock: 5,
    expirationDate: '',
    batchNumber: '',
    activeIngredient: '',
    requiresPrescription: false,
    vehicleCompatibility: '',
    brand: '',
    imeiSerial: '',
    warrantyDays: '',
    size: '',
    color: '',
    unitOfMeasure: 'Unidad',
    location: '',
    imageUrl: '',
    unitsPerPackage: 1
  });

  useEffect(() => {
    const savedCats = localStorage.getItem(categoriesKey);
    let loadedCats = config.defaultCategories;
    if (savedCats) {
      try {
        loadedCats = JSON.parse(savedCats);
      } catch (e) {}
    } else {
      localStorage.setItem(categoriesKey, JSON.stringify(config.defaultCategories));
    }
    setCategories(loadedCats);

    if (initialData) {
      setFormData({
        unitOfMeasure: 'Unidad',
        batchNumber: '',
        activeIngredient: '',
        requiresPrescription: false,
        vehicleCompatibility: '',
        brand: '',
        imeiSerial: '',
        warrantyDays: '',
        size: '',
        color: '',
        ...initialData,
        stock:
          initialData.stock !== '' && initialData.stock !== undefined && initialData.stock !== null
            ? Math.max(0, Number(initialData.stock) || 0)
            : '',
        minStock:
          initialData.minStock !== '' && initialData.minStock !== undefined && initialData.minStock !== null
            ? Math.max(0, Number(initialData.minStock) || 0)
            : 1,
      });
    } else {
      setFormData({
        name: '',
        code: '',
        referenceCode: '',
        category: loadedCats.length > 0 ? loadedCats[0] : config.defaultCategories[0],
        supplier: '',
        price: '',
        priceFrequent: '',
        priceWholesale: '',
        costPrice: '',
        stock: '',
        minStock: 5,
        expirationDate: '',
        batchNumber: '',
        activeIngredient: '',
        requiresPrescription: false,
        vehicleCompatibility: '',
        brand: '',
        imeiSerial: '',
        warrantyDays: '',
        size: '',
        color: '',
        unitOfMeasure: 'Unidad',
        location: '',
        imageUrl: '',
        unitsPerPackage: 1
      });
    }
  }, [initialData, isOpen]);

  const formDataRef = useRef(formData);
  formDataRef.current = formData;
  const isCategoryOpenRef = useRef(isCategoryOpen);
  isCategoryOpenRef.current = isCategoryOpen;
  const isSubmittingRef = useRef(isSubmitting);
  isSubmittingRef.current = isSubmitting;

  // Escaneo inteligente: distingue código de barras 1D vs código QR (que suele traer el nombre del producto)
  // y respeta el campo donde el usuario colocó el cursor.
  useEffect(() => {
    if (!isOpen) return;
    const detector = createScanDetector();
    let formBeforeScan: Product | null = null;
    let fieldAtScanStart: string | null = null;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isCategoryOpenRef.current) {
          e.preventDefault();
          e.stopPropagation();
          setIsCategoryOpen(false);
          return;
        }
        if (!isSubmittingRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
        return;
      }

      if (e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
      const { isFirstKey, code } = detector.push(e.key, e.timeStamp);
      if (isFirstKey) {
        formBeforeScan = formDataRef.current;
        const active = document.activeElement as HTMLElement | null;
        fieldAtScanStart = active?.getAttribute?.('data-scan-field') || null;
      }

      if (code && formBeforeScan) {
        e.preventDefault(); // Evitar que el Enter del escáner envíe el formulario accidentalmente.
        e.stopPropagation();

        const payloadKind = classifyScannedPayload(code);
        const currentField =
          fieldAtScanStart ||
          (document.activeElement as HTMLElement | null)?.getAttribute?.('data-scan-field') ||
          null;

        // 1. Si el cursor está en Cód. Referencia, siempre respetar ese campo
        if (currentField === 'referenceCode') {
          setFormData({ ...formBeforeScan, referenceCode: code });
          formBeforeScan = null;
          fieldAtScanStart = null;
          return;
        }

        // 2. Si el escaneo es un QR con nombre/texto O el usuario puso el cursor en Nombre (y ya tiene código o escanea texto)
        const shouldGoToName =
          payloadKind === 'qr-text' ||
          (currentField === 'name' && Boolean(String(formBeforeScan.code || '').trim()));

        if (shouldGoToName) {
          const cleanName = extractProductNameFromQr(code);
          const nextCat = predictCategory(config, cleanName, formBeforeScan.category);
          setFormData({ ...formBeforeScan, name: cleanName, category: nextCat });
          formBeforeScan = null;
          fieldAtScanStart = null;
          return;
        }

        // 3. Código de barras 1D: llenar `code` (al editar un producto existente solo si el cursor está explícitamente en `code`)
        if (!formBeforeScan.id || currentField === 'code') {
          setFormData({ ...formBeforeScan, code });
        }

        formBeforeScan = null;
        fieldAtScanStart = null;
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, config, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    
    try {
      const safeNum = (v: any, fallback = 0) => {
        if (v === '' || v === null || v === undefined) return fallback;
        const parsed = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
        return isNaN(parsed) ? fallback : parsed;
      };

      // Normalizar datos completos evitando campos undefined que rechazaría Firestore
      const normalizedProduct: any = {
        ...formData,
        name: String(formData.name ?? '').trim(),
        code: String(formData.code ?? '').trim(),
        referenceCode: String(formData.referenceCode ?? '').trim(),
        category: formData.category || 'General',
        supplier: formData.supplier || '',
        price: Math.max(0, safeNum(formData.price, 0)),
        priceFrequent: Math.max(0, safeNum(formData.priceFrequent, 0)),
        priceWholesale: Math.max(0, safeNum(formData.priceWholesale, 0)),
        costPrice: Math.max(0, safeNum(formData.costPrice, 0)),
        stock: Math.max(0, safeNum(formData.stock, 0)),
        minStock: Math.max(0, safeNum(formData.minStock, 1)),
        expirationDate: formData.expirationDate || '',
        batchNumber: String(formData.batchNumber ?? '').trim(),
        activeIngredient: String(formData.activeIngredient ?? '').trim(),
        requiresPrescription: Boolean(formData.requiresPrescription),
        vehicleCompatibility: String(formData.vehicleCompatibility ?? '').trim(),
        brand: String(formData.brand ?? '').trim(),
        imeiSerial: String(formData.imeiSerial ?? '').trim(),
        warrantyDays: safeNum(formData.warrantyDays, 0),
        size: String(formData.size ?? '').trim(),
        color: String(formData.color ?? '').trim(),
        unitOfMeasure: String(formData.unitOfMeasure || 'Unidad').trim() || 'Unidad',
        location: (formData.location || '').trim(),
        imageUrl: formData.imageUrl || '',
        unitsPerPackage: safeNum(formData.unitsPerPackage, 1)
      };

      if (formData.id) {
        normalizedProduct.id = formData.id;
      } else {
        delete normalizedProduct.id;
      }

      const result = await onSave(normalizedProduct);
      // Solo cerrar el modal si el guardado NO falló (evita que el usuario pierda lo que escribió)
      if (result !== false) {
        onClose();
      }
    } catch (err) {
      console.error("Error al procesar y guardar producto:", err);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddCategory = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (newCategory.trim() && !categories.includes(newCategory.trim())) {
      const updated = [...categories, newCategory.trim()];
      setCategories(updated);
      localStorage.setItem(categoriesKey, JSON.stringify(updated));
      setFormData({...formData, category: newCategory.trim()});
      setNewCategory('');
      setIsCategoryOpen(false);
    }
  };

  const handleDeleteCategory = (e: React.MouseEvent, catToRemove: string) => {
    e.stopPropagation();
    if (window.confirm(`¿Eliminar la categoría "${catToRemove}"?`)) {
      const updated = categories.filter(c => c !== catToRemove);
      setCategories(updated);
      localStorage.setItem(categoriesKey, JSON.stringify(updated));
      if (formData.category === catToRemove) {
        setFormData({...formData, category: updated[0] || ''});
      }
    }
  };

  const handleNameChange = (newName: string) => {
    setFormData({ ...formData, name: newName, category: predictCategory(config, newName, formData.category) });
  };

  const parseNumberInput = (value: string) => {
    if (value === '') return '';
    const parsed = parseFloat(value);
    if (!Number.isFinite(parsed)) return '';
    return Math.max(0, parsed);
  };

  return createPortal(
    <div className="checkout-modal-overlay" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 99999, padding: '24px' }} onClick={onClose}>
      <div className="card" style={{ width: '100%', maxWidth: '600px', display: 'flex', flexDirection: 'column', padding: 0, overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
        
        {/* Header */}
        <div style={{ padding: '20px 24px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-app)' }}>
          <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800 }}>
            {initialData ? `Editar ${productLabel}` : `Nuevo ${productLabel}`}
          </h2>
          <button type="button" className="btn btn-outline" onClick={onClose} style={{ padding: '6px', border: 'none' }}>
            <X size={20} />
          </button>
        </div>

        {/* Body (Formulario) */}
        <div style={{ padding: '24px', overflowY: 'auto', maxHeight: '70vh' }}>
          <form id="product-form" onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            
            {/* Nombre del Producto */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Nombre del {productLabel}</label>
                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Escanea QR aquí para llenar el nombre</span>
              </div>
              <input 
                type="text" 
                required
                data-scan-field="name"
                value={formData.name}
                onChange={e => handleNameChange(e.target.value)}
                placeholder={`Ej. ${config.labels.productExample}`}
                style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '10px 12px', borderRadius: 'var(--radius-md)', outline: 'none' }} 
              />
            </div>

            {/* Código + Código Referencia + Categoría */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '16px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Código (SKU/Barras)</label>
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, code: generateUniqueBarcode(existingCodes, 'CODE128') })}
                    style={{ background: 'none', border: 'none', color: 'var(--accent-primary)', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                    title="Generar código único automáticamente"
                  >
                    <RefreshCw size={12} /> Generar
                  </button>
                </div>
                <input 
                  type="text" 
                  required
                  data-scan-field="code"
                  value={formData.code}
                  onChange={e => setFormData({...formData, code: e.target.value})}
                  placeholder="Escanea o escribe"
                  style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '10px 12px', borderRadius: 'var(--radius-md)', outline: 'none' }} 
                />
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Cód. Referencia (Opcional)</label>
                <input 
                  type="text" 
                  data-scan-field="referenceCode"
                  value={formData.referenceCode || ''}
                  onChange={e => setFormData({...formData, referenceCode: e.target.value})}
                  placeholder="Ej. OEM-12345"
                  style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '10px 12px', borderRadius: 'var(--radius-md)', outline: 'none' }} 
                />
              </div>
              
              {/* Custom Category Dropdown */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', position: 'relative' }}>
                <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Categoría</label>
                <div 
                  onClick={() => setIsCategoryOpen(!isCategoryOpen)}
                  style={{ 
                    background: 'var(--bg-app)', 
                    border: isCategoryOpen ? '1px solid var(--accent-primary)' : '1px solid var(--border-medium)', 
                    color: 'var(--text-primary)', 
                    padding: '10px 12px', 
                    borderRadius: 'var(--radius-md)', 
                    cursor: 'pointer',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    userSelect: 'none'
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{formData.category}</span>
                  <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: isCategoryOpen ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 0.2s', flexShrink: 0 }}>
                    <path d="m6 9 6 6 6-6"/>
                  </svg>
                </div>

                {isCategoryOpen && (
                  <div style={{
                    position: 'absolute',
                    top: '100%',
                    left: 0,
                    right: 0,
                    marginTop: '4px',
                    background: 'var(--bg-card)',
                    border: '1px solid var(--border-medium)',
                    borderRadius: 'var(--radius-md)',
                    boxShadow: 'var(--shadow-lg)',
                    zIndex: 10,
                    overflow: 'hidden'
                  }}>
                    <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                      {categories.map(cat => (
                        <div 
                          key={cat}
                          onClick={() => {
                            setFormData({...formData, category: cat});
                            setIsCategoryOpen(false);
                          }}
                          style={{
                            padding: '10px 12px',
                            cursor: 'pointer',
                            color: formData.category === cat ? 'var(--accent-primary)' : 'var(--text-primary)',
                            background: formData.category === cat ? 'var(--accent-primary-light)' : 'transparent',
                            transition: 'background 0.2s',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center'
                          }}
                          onMouseEnter={(e) => {
                            if (formData.category !== cat) e.currentTarget.style.background = 'var(--bg-app)';
                          }}
                          onMouseLeave={(e) => {
                            if (formData.category !== cat) e.currentTarget.style.background = 'transparent';
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{cat}</span>
                          <button
                            type="button"
                            onClick={(e) => handleDeleteCategory(e, cat)}
                            style={{ background: 'none', border: 'none', color: 'var(--accent-danger)', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center' }}
                            title="Eliminar categoría"
                          >
                            <X size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                    <div style={{ padding: '8px', borderTop: '1px solid var(--border-medium)', display: 'flex', gap: '8px' }}>
                      <input 
                        type="text" 
                        value={newCategory}
                        onChange={(e) => setNewCategory(e.target.value)}
                        placeholder="Nueva categoría..."
                        style={{ flex: 1, background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '6px 8px', borderRadius: '4px', outline: 'none', fontSize: '0.8rem' }}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddCategory(e as any);
                          }
                        }}
                      />
                      <button 
                        type="button"
                        onClick={handleAddCategory}
                        style={{ background: 'var(--accent-primary)', color: 'white', border: 'none', borderRadius: '4px', padding: '0 12px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600 }}
                      >
                        +
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Suplidor */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '8px' }}>
              <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Suplidor / Proveedor (Opcional)</label>
              <SupplierSelect
                value={formData.supplier || ''}
                suppliers={suppliers}
                onChange={supplier => setFormData({...formData, supplier})}
              />
            </div>

            {/* PRECIOS Y COSTO (separado por líneas finas sin caja anidada) */}
            <div style={{ paddingTop: '14px', borderTop: '1px solid var(--border-light)' }}>
              <h4 style={{ margin: '0 0 12px 0', fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>Niveles de Precio</h4>
              
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px', marginBottom: '12px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Precio de Costo ($)</label>
                  <input 
                    type="number" step="0.01" min="0"
                    value={formData.costPrice}
                    onChange={e => setFormData({...formData, costPrice: parseNumberInput(e.target.value)})}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="0.00"
                    style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }} 
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--accent-primary)' }}>Precio Normal ($)</label>
                  <input 
                    type="number" step="0.01" min="0" required
                    value={formData.price}
                    onChange={e => setFormData({...formData, price: parseNumberInput(e.target.value)})}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="0.00"
                    style={{ background: 'var(--bg-app)', border: '1px solid var(--accent-primary)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }} 
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Cliente Frecuente ($)</label>
                  <input 
                    type="number" step="0.01" min="0"
                    value={formData.priceFrequent}
                    onChange={e => setFormData({...formData, priceFrequent: parseNumberInput(e.target.value)})}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="Opcional"
                    style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }} 
                  />
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>{config.labels.wholesalePrice} ($)</label>
                  <input 
                    type="number" step="0.01" min="0"
                    value={formData.priceWholesale}
                    onChange={e => setFormData({...formData, priceWholesale: parseNumberInput(e.target.value)})}
                    onWheel={(e) => e.currentTarget.blur()}
                    placeholder="Opcional"
                    style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }} 
                  />
                </div>
              </div>

              {/* Margen de Ganancia */}
              {typeof formData.costPrice === 'number' && typeof formData.price === 'number' && formData.costPrice > 0 && formData.price > 0 && (() => {
                const margin = ((formData.price - formData.costPrice) / formData.price) * 100;
                const profit = formData.price - formData.costPrice;
                const isGood = margin >= 30;
                const isWarning = margin >= 15 && margin < 30;
                const color = isGood ? 'var(--accent-success)' : isWarning ? 'var(--accent-warning)' : 'var(--accent-danger)';
                return (
                  <div style={{
                    marginTop: '10px',
                    paddingTop: '10px',
                    borderTop: '1px solid var(--border-light)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}>
                    <span style={{ fontSize: '0.83rem', fontWeight: 700, color }}>
                      Margen Normal: {margin.toFixed(1)}%
                    </span>
                    <span style={{ fontSize: '0.83rem', fontWeight: 700, color, fontVariantNumeric: 'tabular-nums' }}>
                      +${profit.toFixed(2)} / unidad
                    </span>
                  </div>
                );
              })()}
            </div>

            {/* Campos específicos según el tipo de negocio */}
            {(hasFeature('vehicleCompatibility') ||
              hasFeature('imeiWarranty') ||
              hasFeature('expirationBatch') ||
              hasFeature('pharmacyRx') ||
              hasFeature('apparelVariants') ||
              hasFeature('fractionalUnits')) && (
              <div style={{ paddingTop: '14px', borderTop: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                <h4 style={{ margin: 0, fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                  Datos de {config.label}
                </h4>

                {/* Repuestos: Compatibilidad de Vehículo y Marca */}
                {hasFeature('vehicleCompatibility') && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: '12px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Compatibilidad / Vehículo</label>
                      <input
                        type="text"
                        value={formData.vehicleCompatibility || ''}
                        onChange={e => setFormData({ ...formData, vehicleCompatibility: e.target.value })}
                        placeholder="Ej. Toyota Corolla 2016-2022"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Marca</label>
                      <input
                        type="text"
                        value={formData.brand || ''}
                        onChange={e => setFormData({ ...formData, brand: e.target.value })}
                        placeholder="Ej. Bosch, NGK, Denso"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                  </div>
                )}

                {/* Celulares: IMEI / Serie y Garantía */}
                {hasFeature('imeiWarranty') && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: '12px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>IMEI / Número de Serie</label>
                      <input
                        type="text"
                        value={formData.imeiSerial || ''}
                        onChange={e => setFormData({ ...formData, imeiSerial: e.target.value })}
                        placeholder="Opcional (15 dígitos o serie)"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Garantía (días)</label>
                      <input
                        type="number"
                        min="0"
                        value={formData.warrantyDays ?? ''}
                        onChange={e => setFormData({ ...formData, warrantyDays: parseNumberInput(e.target.value) })}
                        onWheel={(e) => e.currentTarget.blur()}
                        placeholder="Ej. 30, 90, 365"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                  </div>
                )}

                {/* Ropa: Talla, Color y Marca */}
                {hasFeature('apparelVariants') && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Talla / Número</label>
                      <input
                        type="text"
                        value={formData.size || ''}
                        onChange={e => setFormData({ ...formData, size: e.target.value })}
                        placeholder="Ej. M, XL, 42"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Color</label>
                      <input
                        type="text"
                        value={formData.color || ''}
                        onChange={e => setFormData({ ...formData, color: e.target.value })}
                        placeholder="Ej. Azul marino"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Marca</label>
                      <input
                        type="text"
                        value={formData.brand || ''}
                        onChange={e => setFormData({ ...formData, brand: e.target.value })}
                        placeholder="Opcional"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                  </div>
                )}

                {/* Farmacia / Colmado: Fecha de Vencimiento y Lote */}
                {hasFeature('expirationBatch') && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Fecha de Vencimiento</label>
                      <input
                        type="date"
                        value={formData.expirationDate || ''}
                        onChange={e => setFormData({ ...formData, expirationDate: e.target.value })}
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Número de Lote</label>
                      <input
                        type="text"
                        value={formData.batchNumber || ''}
                        onChange={e => setFormData({ ...formData, batchNumber: e.target.value })}
                        placeholder="Ej. LOT-2026-A"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                  </div>
                )}

                {/* Farmacia: Principio Activo y Receta */}
                {hasFeature('pharmacyRx') && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1.4fr 1fr', gap: '12px', alignItems: 'end' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Principio Activo / Laboratorio</label>
                      <input
                        type="text"
                        value={formData.activeIngredient || ''}
                        onChange={e => setFormData({ ...formData, activeIngredient: e.target.value })}
                        placeholder="Ej. Paracetamol 500mg / Bayer"
                        style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                      />
                    </div>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: '0.84rem', fontWeight: 600, color: 'var(--text-primary)', padding: '9px 0', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(formData.requiresPrescription)}
                        onChange={e => setFormData({ ...formData, requiresPrescription: e.target.checked })}
                        style={{ accentColor: 'var(--accent-primary)', width: '16px', height: '16px' }}
                      />
                      Requiere receta médica
                    </label>
                  </div>
                )}

                {/* Colmado / Ferretería / General: Unidad de Medida */}
                {hasFeature('fractionalUnits') && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <label style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Unidad de Medida (permite decimales en libras, kilos, metros)</label>
                    <select
                      value={formData.unitOfMeasure || 'Unidad'}
                      onChange={e => setFormData({ ...formData, unitOfMeasure: e.target.value })}
                      style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '9px 12px', borderRadius: 'var(--radius-sm)', outline: 'none' }}
                    >
                      {UNIT_OF_MEASURE_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* Stock + Stock Mínimo */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', paddingTop: '14px', borderTop: '1px solid var(--border-light)' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Stock Inicial (Cant.)</label>
                <input 
                  type="number" min="0" step={hasFeature('fractionalUnits') ? '0.01' : '1'}
                  value={formData.stock}
                  onChange={e => setFormData({...formData, stock: parseNumberInput(e.target.value)})}
                  onWheel={(e) => e.currentTarget.blur()}
                  placeholder="0 (Libre)"
                  style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '10px 12px', borderRadius: 'var(--radius-md)', outline: 'none' }} 
                />
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Stock Mínimo (Alerta)</label>
                <input 
                  type="number" min="0"
                  value={formData.minStock}
                  onChange={e => setFormData({...formData, minStock: parseNumberInput(e.target.value)})}
                  onWheel={(e) => e.currentTarget.blur()}
                  placeholder="5"
                  style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '10px 12px', borderRadius: 'var(--radius-md)', outline: 'none' }} 
                />
              </div>
            </div>

            {/* Ubicación */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: '8px' }}>
              <label style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Ubicación Física</label>
              <input 
                type="text" 
                value={formData.location || ''}
                onChange={e => setFormData({...formData, location: e.target.value})}
                placeholder="Ej. Pasillo 3, Estante B"
                style={{ background: 'var(--bg-app)', border: '1px solid var(--border-medium)', color: 'var(--text-primary)', padding: '10px 12px', borderRadius: 'var(--radius-md)', outline: 'none' }} 
              />
            </div>

          </form>
        </div>

        {/* Footer */}
        <div style={{ padding: '16px 24px', borderTop: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', background: 'var(--bg-app)' }}>
          <div>
            {onOpenBarcodeModal && (
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => onOpenBarcodeModal(formData)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: 'var(--accent-primary)', borderColor: 'var(--accent-primary)', fontWeight: 600 }}
                title="Abrir creador de etiquetas térmicas con este nombre y código"
              >
                <Barcode size={17} /> Etiqueta Térmica
              </button>
            )}
          </div>
          <div style={{ display: 'flex', gap: '12px' }}>
            <button type="button" className="btn btn-outline" onClick={onClose} disabled={isSubmitting}>
              Cancelar
            </button>
            <button type="submit" form="product-form" className="btn btn-primary" disabled={isSubmitting} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Save size={18} /> {isSubmitting ? 'Guardando...' : (initialData ? 'Guardar Cambios' : `Agregar ${productLabel}`)}
            </button>
          </div>
        </div>

      </div>
    </div>,
    document.body
  );
};

export default ProductFormModal;
