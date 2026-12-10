import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import { Search, ShoppingCart, Trash2, Plus, Minus, CreditCard, Banknote, PauseCircle, PlayCircle, Printer, Tag, X, Calendar, MapPin, StickyNote, FileText, History, Wrench, Mic, MicOff, ChevronDown, ChevronUp, Phone, UserPlus, Car, ShieldCheck, Truck, ClipboardList } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useBusiness } from '../context/BusinessContext';
import { isFractionalUnit } from '../config/businessTypes';
import { useVoiceAssistant } from '../context/VoiceAssistantContext';
import { searchByRnc } from '../utils/rncLookup';
import { printQuoteTicket } from '../utils/ticketPrinter';

import { logAuditEvent } from '../firebase/auditService';
import { subscribeToMechanics } from '../firebase/localMechanicsService';
import { addCustomer, subscribeToCustomers } from '../firebase/customersService';
import { adjustInventoryStock } from '../firebase/inventoryService';
import { addSale } from '../firebase/localSalesService';
import { addQuote } from '../firebase/quotesService';
import { isRepairBarcode, findRepairByCode, getRepairBalance, markRepairDelivered, getLocalRepairs, subscribeToRepairs } from '../firebase/repairsService';
import type { RepairOrder } from '../firebase/repairsService';
import { invoke } from '@tauri-apps/api/core';
import Toast from './Toast';
import RadixSelect from './ui/RadixSelect';
import { addMoney, calcLineTotal, mulMoney, subMoney } from '../utils/money';
import { normalizeString, smartSearch, isBarcodeLikeQuery, findExactBarcodeMatch } from '../utils/searchEngine';
import { toDayKey } from '../utils/dateRanges';
import {
  addDaysToIsoDate,
  getSaleBalanceDue,
  getSalePaidAmount,
  isCreditSale,
  roundMoney,
  saleBelongsToCustomer,
  type PaymentChannel,
} from '../utils/creditHelpers';

const MAX_CUSTOMER_SUGGESTIONS = 6;

const CustomPriceBadge = () => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 6px', borderRadius: '4px', background: 'var(--accent-success-light)', color: 'var(--accent-success)', fontSize: '0.7rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
    <Tag size={10} /> Precio único
  </span>
);

const getLocationLabel = (product: any) => (product.location ? `Ubic: ${product.location}` : 'Sin ubicación');

interface POSInterfaceProps {
  salesHistory: any[];
  setSalesHistory: (val: any[]) => void;
  inventory: any[];
  isVoucherMode: boolean;
  onOpenVoucher?: () => void;
  onCloseVoucher?: () => void;
}

const POSInterface: React.FC<POSInterfaceProps> = ({ salesHistory, setSalesHistory, inventory, isVoucherMode, onOpenVoucher, onCloseVoucher }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentUser, userData, companyId, hasPremium } = useAuth();
  const { hasFeature } = useBusiness();
  const repairsEnabled = (hasFeature as (f: string) => boolean)('cellphoneRepairs');
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const currency = userData?.currency || '$';
  const taxEnabled = userData?.taxEnabled !== false;
  const baseTax = userData?.taxRate !== undefined ? userData.taxRate / 100 : 0.16;
  const taxRateVal = taxEnabled ? baseTax : 0;

  const voiceCtx = useVoiceAssistant();
  const [localCart, setLocalCart] = useState<any[]>([]);
  const cart = voiceCtx ? voiceCtx.cart : localCart;
  const setCart = voiceCtx ? voiceCtx.setCart : setLocalCart;

  useEffect(() => {
    (window as any).posCartActive = !voiceCtx && cart.length > 0;
    return () => {
      (window as any).posCartActive = false;
    };
  }, [cart, voiceCtx]);

  const [posAlert, setPosAlert] = useState<{ message: string, type: 'success' | 'error' | 'warning' } | null>(null);
  const [localHeldCarts, setLocalHeldCarts] = useState<any[][]>([]);
  const heldCarts = voiceCtx ? voiceCtx.heldCarts : localHeldCarts;
  const setHeldCarts = voiceCtx ? voiceCtx.setHeldCarts : setLocalHeldCarts;
  
  const [isSearchingRnc, setIsSearchingRnc] = useState(false);

  const lookupRnc = async (rnc: string) => {
    if (!rnc || rnc.length < 9) return;
    setIsSearchingRnc(true);
    try {
      const result = await searchByRnc(rnc);
      if (result) {
        setClientName(result.nombre_razon_social || result.nombre_comercial);
      }
    } catch (error) {
      console.error('Error fetching RNC:', error);
    } finally {
      setIsSearchingRnc(false);
    }
  };
  
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('Todos');
  

  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState<'processing' | 'success'>('processing');
  
  const [modifierItem, setModifierItem] = useState<any | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentChannel>('Efectivo');
  const [amountReceived, setAmountReceived] = useState<string>('');
  const [quickCash, setQuickCash] = useState<number | null>(null);
  const [isCreditSaleMode, setIsCreditSaleMode] = useState<boolean>(false);
  const [creditDownPayment, setCreditDownPayment] = useState<string>('');
  const [lastCompletedSale, setLastCompletedSale] = useState<any | null>(null);
  
  // Estado para la entrada manual del producto seleccionado
  const [pendingItem, setPendingItem] = useState<any | null>(null);
  const [pendingQuantity, setPendingQuantity] = useState<number>(1);
  const [pendingPrice, setPendingPrice] = useState<number>(0);
  
  
  const [localClientName, setLocalClientName] = useState('');
  const [localClientAddress, setLocalClientAddress] = useState('');
  const [localClientRnc, setLocalClientRnc] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [localInvoiceType, setLocalInvoiceType] = useState<'ticket' | 'consumo' | 'credito'>(isVoucherMode ? 'consumo' : 'ticket');
  const [saleDate, setSaleDate] = useState(() => toDayKey(new Date()));
  const [localSaleNote, setLocalSaleNote] = useState('');
  const [voucherDocument, setVoucherDocument] = useState('');
  const [isFormExpanded, setIsFormExpanded] = useState(true);
  const [isSavingQuickCustomer, setIsSavingQuickCustomer] = useState(false);

  // Campos adaptativos por tipo de negocio
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [saleImei, setSaleImei] = useState('');
  const [saleWarrantyDays, setSaleWarrantyDays] = useState('');
  const [prescriptionRef, setPrescriptionRef] = useState('');
  const [deliveryDriver, setDeliveryDriver] = useState('');
  const [deliveryFee, setDeliveryFee] = useState('');

  const [mechanics, setMechanics] = useState<any[]>([]);
  const [selectedMechanic, setSelectedMechanic] = useState<string>('');
  const [localPriceLevel, setLocalPriceLevel] = useState<'normal' | 'frequent' | 'wholesale'>('normal');

  const [customers, setCustomers] = useState<any[]>([]);
  const [localSelectedCustomerId, setLocalSelectedCustomerId] = useState('');
  const [showCustomerList, setShowCustomerList] = useState(false);

  const clientName = voiceCtx ? voiceCtx.clientName : localClientName;
  const setClientName = voiceCtx ? voiceCtx.setClientName : setLocalClientName;
  const clientAddress = voiceCtx ? voiceCtx.clientAddress : localClientAddress;
  const setClientAddress = voiceCtx ? voiceCtx.setClientAddress : setLocalClientAddress;
  const clientRnc = voiceCtx ? voiceCtx.clientRnc : localClientRnc;
  const setClientRnc = voiceCtx ? voiceCtx.setClientRnc : setLocalClientRnc;
  const invoiceType = voiceCtx ? voiceCtx.invoiceType : localInvoiceType;
  const setInvoiceType = voiceCtx ? voiceCtx.setInvoiceType : setLocalInvoiceType;
  const saleNote = voiceCtx ? voiceCtx.saleNote : localSaleNote;
  const setSaleNote = voiceCtx ? voiceCtx.setSaleNote : setLocalSaleNote;
  const priceLevel = voiceCtx ? voiceCtx.priceLevel : localPriceLevel;
  const setPriceLevel = voiceCtx ? voiceCtx.setPriceLevel : setLocalPriceLevel;
  const selectedCustomerId = voiceCtx ? voiceCtx.selectedCustomerId : localSelectedCustomerId;
  const setSelectedCustomerId = voiceCtx ? voiceCtx.setSelectedCustomerId : setLocalSelectedCustomerId;

  useEffect(() => {
    if (!effectiveCompanyId) return;
    return subscribeToMechanics(effectiveCompanyId, (data) => setMechanics(data));
  }, [effectiveCompanyId]);

  useEffect(() => {
    if (!effectiveCompanyId) return;
    return subscribeToCustomers(effectiveCompanyId, (data) => setCustomers(data));
  }, [effectiveCompanyId]);

  const selectedCustomer = customers.find(c => c.id === selectedCustomerId);
  const customPrices: Record<string, number> = selectedCustomer?.customPrices || {};
  const customPriceCount = Object.keys(customPrices).length;
  const selectedCustomerDebt = useMemo(() => {
    if (!selectedCustomer) return 0;
    return roundMoney(
      salesHistory
        .filter(s => s.status !== 'returned' && isCreditSale(s) && saleBelongsToCustomer(s, selectedCustomer))
        .reduce((acc, s) => acc + getSaleBalanceDue(s), 0)
    );
  }, [selectedCustomer, salesHistory]);

  const customerSuggestions = useMemo(() => {
    const term = normalizeString(clientName);
    if (!term) return [];
    return customers
      .filter(c => normalizeString(c.name || '').includes(term) || normalizeString(c.documentId || '').includes(term) || normalizeString(c.phone || '').includes(term))
      .slice(0, MAX_CUSTOMER_SUGGESTIONS);
  }, [customers, clientName]);

  const selectCustomer = (customer: any) => {
    setSelectedCustomerId(customer.id);
    setClientName(customer.name);
    setClientRnc(customer.documentId || '');
    setClientPhone(customer.phone || '');
    setClientAddress(customer.address || '');
    setShowCustomerList(false);
  };

  const handleQuickSaveCustomer = async () => {
    const trimmedName = clientName.trim();
    if (!trimmedName || isSavingQuickCustomer) return;
    setIsSavingQuickCustomer(true);
    try {
      const newId = await addCustomer(effectiveCompanyId, {
        name: trimmedName,
        documentId: clientRnc.trim(),
        phone: clientPhone.trim(),
        address: clientAddress.trim(),
        email: '',
        points: 0,
        status: 'Activo',
        registeredDate: toDayKey(new Date()),
      });
      setSelectedCustomerId(newId);
      setPosAlert({ message: `Cliente "${trimmedName}" guardado en el directorio.`, type: 'success' });
    } catch (err: any) {
      setPosAlert({ message: err?.message || 'No se pudo guardar el cliente.', type: 'error' });
    } finally {
      setIsSavingQuickCustomer(false);
    }
  };

  const resetSaleForm = () => {
    setClientName('');
    setSelectedCustomerId('');
    setClientRnc('');
    setClientPhone('');
    setClientAddress('');
    setSaleNote('');
    setVoucherDocument('');
    setInvoiceType(isVoucherMode ? 'consumo' : 'ticket');
    setSelectedMechanic('');
    setPriceLevel('normal');
    setIsCreditSaleMode(false);
    setCreditDownPayment('');
    setVehiclePlate('');
    setSaleImei('');
    setSaleWarrantyDays('');
    setPrescriptionRef('');
    setDeliveryDriver('');
    setDeliveryFee('');
  };

  const getLevelPrice = (product: any, level: string) => {
    if (level === 'frequent' && product.priceFrequent) return parseFloat(product.priceFrequent);
    if (level === 'wholesale' && product.priceWholesale) return parseFloat(product.priceWholesale);
    return parseFloat(product.price) || 0;
  };

  const getCustomPrice = (product: any): number | null => {
    const price = customPrices[product.id];
    return price > 0 ? price : null;
  };

  const getPrice = (product: any, level: string) => getCustomPrice(product) ?? getLevelPrice(product, level);

  // Solo reacciona a cambios reales de precios: una actualización ajena del cliente no debe pisar el carrito.
  const customPricesKey = JSON.stringify(customPrices);

  useEffect(() => {
    setCart(prev => prev.map(item => {
      // item.price ya viene modificado, así que los precios base se leen del inventario.
      const product = inventory.find(p => p.id === item.id) || item;
      return {
        ...item,
        price: getPrice(product, priceLevel),
        regularPrice: getLevelPrice(product, priceLevel),
        isCustomPrice: getCustomPrice(product) !== null
      };
    }));
  }, [priceLevel, selectedCustomerId, customPricesKey]);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const clientNameInputRef = useRef<HTMLInputElement>(null);

  // Motor de búsqueda inteligente ultra-rápido y tolerante a fallos (incluye atributos por rubro)
  const filteredProducts = useMemo(() => {
    if (searchTerm.trim() === '') return [];
    const items = selectedCategory === 'Todos' ? inventory : inventory.filter(p => p.category === selectedCategory);
    return smartSearch(items, searchTerm, [
      'name',
      'code',
      'referenceCode',
      'category',
      'vehicleCompatibility',
      'imeiSerial',
      'activeIngredient',
      'batchNumber',
      'size',
      'color',
      'brand',
    ]);
  }, [inventory, selectedCategory, searchTerm]);

  const subtotal = addMoney(...cart.map((item) => calcLineTotal(item.price, item.quantity, item.discount || 0)));
  const tax = mulMoney(subtotal, taxRateVal);
  const deliveryFeeVal = useMemo(() => {
    if (!hasFeature('delivery') || deliveryFee.trim() === '') return 0;
    const parsed = parseFloat(deliveryFee);
    return Number.isFinite(parsed) && parsed > 0 ? roundMoney(parsed) : 0;
  }, [hasFeature, deliveryFee]);
  const total = addMoney(subtotal, tax, deliveryFeeVal);
  const parsedCreditDownPayment = useMemo(() => {
    if (!isCreditSaleMode || creditDownPayment.trim() === '') return 0;
    const val = parseFloat(creditDownPayment);
    return Number.isFinite(val) && val > 0 ? roundMoney(val) : 0;
  }, [isCreditSaleMode, creditDownPayment]);
  const creditBalancePreview = useMemo(
    () => Math.max(0, subMoney(total, Math.min(total, parsedCreditDownPayment))),
    [total, parsedCreditDownPayment]
  );

  const cancelPendingSelection = () => {
    setPendingItem(null);
    setSearchTerm('');
    setPendingQuantity(1);
    setPendingPrice(0);
    setTimeout(() => searchInputRef.current?.focus(), 0);
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
      if (e.key === 'Escape') {
        if (isPaymentModalOpen) {
          e.preventDefault();
          setIsPaymentModalOpen(false);
        } else if (modifierItem) {
          e.preventDefault();
          setModifierItem(null);
        } else if (showCustomerList) {
          e.preventDefault();
          setShowCustomerList(false);
        } else if (pendingItem) {
          // ESC saca el ítem seleccionado y devuelve el foco al buscador sin tocar el carrito.
          e.preventDefault();
          cancelPendingSelection();
        } else if (searchTerm.trim() !== '') {
          // ESC limpia el buscador para buscar otro producto sin borrar el carrito.
          e.preventDefault();
          setSearchTerm('');
          setTimeout(() => searchInputRef.current?.focus(), 0);
        }
        return;
      }
      if (e.key === 'Enter') {
        if (document.activeElement?.closest('[data-ignore-pos-enter="true"]')) {
          return;
        }
        if (document.activeElement?.tagName === 'TEXTAREA') {
          return;
        }
        // Orden de reparación escaneada/escrita: se cobra en vez de buscar en inventario.
        if (repairsEnabled && document.activeElement === searchInputRef.current && isRepairBarcode(searchTerm) && !isPaymentModalOpen && !isCheckoutOpen) {
          e.preventDefault();
          addRepairToCart(findRepairByCode(effectiveCompanyId, searchTerm));
          setSearchTerm('');
          setPendingItem(null);
          return;
        }
        if (pendingItem && !isPaymentModalOpen && !isCheckoutOpen && !modifierItem) {
          e.preventDefault();
          addPendingToCart();
          return;
        }
        if (document.activeElement === searchInputRef.current && searchTerm.trim() !== '') {
          e.preventDefault();
          const trimmed = searchTerm.trim();
          if (filteredProducts.length > 0) {
            if (isBarcodeLikeQuery(trimmed)) {
              const exact = findExactBarcodeMatch(filteredProducts, trimmed);
              if (exact) {
                selectProductForEntry(exact);
              } else if (filteredProducts.length === 1) {
                selectProductForEntry(filteredProducts[0]);
              } else {
                setPosAlert({ message: `El código "${trimmed}" no está registrado exactamente en el inventario.`, type: 'error' });
                searchInputRef.current?.select();
              }
            } else {
              selectProductForEntry(filteredProducts[0]);
            }
          } else {
            // Código o producto no registrado: mostrar aviso claro y NUNCA abrir cobro ni elegir otro artículo.
            setPosAlert({ message: `Código o producto "${trimmed}" no registrado en el inventario.`, type: 'error' });
            searchInputRef.current?.select();
          }
          return;
        }
        if (isCheckoutOpen && checkoutStep === 'success') {
          e.preventDefault();
          finishSale();
        } else if (isPaymentModalOpen) {
          e.preventDefault();
          confirmPaymentFromModal();
        } else if (cart.length > 0 && !isCheckoutOpen && !isPaymentModalOpen && !modifierItem) {
          e.preventDefault();
          handleCheckoutTrigger();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cart, pendingItem, pendingQuantity, pendingPrice, isCheckoutOpen, isPaymentModalOpen, modifierItem, showCustomerList, checkoutStep, paymentMethod, amountReceived, isCreditSaleMode, creditDownPayment, total, filteredProducts, searchTerm, repairsEnabled, clientName, saleNote, effectiveCompanyId, isVoucherMode, saleDate]);

  // --- Servicio técnico: cobrar órdenes de reparación en el POS ---
  const addRepairToCart = (order?: RepairOrder) => {
    if (!order) {
      setPosAlert({ message: 'No se encontró la orden de reparación con ese código.', type: 'error' });
      return;
    }
    const balance = getRepairBalance(order);
    if (order.paid || balance <= 0) {
      setPosAlert({ message: `La orden #${String(order.orderNumber).padStart(4, '0')} ya fue pagada o no tiene saldo pendiente.`, type: 'warning' });
      return;
    }
    const lineId = 'repair-' + order.id;
    if (cart.some(item => item.id === lineId)) {
      setPosAlert({ message: 'Esta orden de reparación ya está en la venta.', type: 'warning' });
      return;
    }
    const line = {
      id: lineId,
      name: `Reparación ${order.brand || ''} ${order.model || ''} (Orden #${String(order.orderNumber).padStart(4, '0')})`.replace(/\s+/g, ' '),
      price: balance,
      regularPrice: balance,
      isCustomPrice: false,
      quantity: 1,
      discount: 0,
      note: '',
      isRepair: true,
      repairId: order.id,
      code: order.barcode,
      stock: 9999,
    };
    setCart(prev => (prev.some(item => item.id === lineId) ? prev : [...prev, line]));
    if (!clientName && order.customerName) setClientName(order.customerName);
    if (!saleNote && order.customerPhone) setSaleNote(`Tel: ${order.customerPhone}`);
  };

  // Mantener sincronizadas las órdenes de reparación mientras el cajero está en POS (multi-PC)
  useEffect(() => {
    if (!repairsEnabled || !effectiveCompanyId) return;
    const unsub = subscribeToRepairs(effectiveCompanyId, () => {});
    return () => unsub();
  }, [repairsEnabled, effectiveCompanyId]);

  // Abrir el POS desde Servicio Técnico con una orden lista para cobrar.
  const repairCheckoutId = (location.state as any)?.repairCheckoutId as string | undefined;
  useEffect(() => {
    if (!repairCheckoutId || !repairsEnabled) return;
    const order = getLocalRepairs(effectiveCompanyId).find(r => r.id === repairCheckoutId);
    addRepairToCart(order);
    navigate(location.pathname, { replace: true, state: null });
  }, [repairCheckoutId, repairsEnabled]);

  // En modo Comprobante Fiscal, activar Consumo (B02) automáticamente si estaba en Ticket normal.
  useEffect(() => {
    if (isVoucherMode && invoiceType === 'ticket') {
      setInvoiceType('consumo');
    }
  }, [isVoucherMode]);

  // Cargar una cotización guardada desde el Modal de Cotizaciones directo al carrito del POS.
  const incomingQuote = (location.state as any)?.loadQuote;
  useEffect(() => {
    if (!incomingQuote || !Array.isArray(incomingQuote.items)) return;
    setCart(
      incomingQuote.items.map((it: any) => ({
        ...it,
        quantity: Number(it.quantity) || 1,
        price: Number(it.price) || 0,
        regularPrice: Number(it.regularPrice ?? it.price) || 0,
        discount: Number(it.discount) || 0,
        note: it.note || '',
      }))
    );
    if (incomingQuote.client && incomingQuote.client !== 'Público General') setClientName(incomingQuote.client);
    if (incomingQuote.clientRnc) setClientRnc(incomingQuote.clientRnc);
    if (incomingQuote.clientPhone) setClientPhone(incomingQuote.clientPhone);
    if (incomingQuote.address) setClientAddress(incomingQuote.address);
    if (incomingQuote.note) setSaleNote(incomingQuote.note);
    if (incomingQuote.vehiclePlate) setVehiclePlate(incomingQuote.vehiclePlate);
    navigate(location.pathname, { replace: true, state: null });
  }, [incomingQuote]);

  const nextNcfPreview = useMemo(() => {
    if (!isVoucherMode || invoiceType === 'ticket') return '';
    try {
      const settingsStr = localStorage.getItem('schopy_store_settings');
      const settings = settingsStr ? JSON.parse(settingsStr) : {};
      if (invoiceType === 'credito') {
        const seq = settings.ncfCreditoSequence || 1;
        return `B01${String(seq).padStart(8, '0')}`;
      }
      const seq = settings.ncfConsumoSequence || 1;
      return `B02${String(seq).padStart(8, '0')}`;
    } catch {
      return invoiceType === 'credito' ? 'B0100000001' : 'B0200000001';
    }
  }, [isVoucherMode, invoiceType, salesHistory.length]);

  const addToCart = (product: any) => {
    const safeStock = Math.max(0, Number(product.stock) || 0);
    const existingInCart = cart.find(item => item.id === product.id);
    const nextQty = (Number(existingInCart?.quantity) || 0) + 1;
    if (safeStock <= 0) {
      setPosAlert({
        message: `Sin stock en sistema para ${product.name} (0 uds). La venta se permitirá pero el stock nunca bajará de 0.`,
        type: 'warning',
      });
    } else if (nextQty > safeStock) {
      setPosAlert({
        message: `Aviso: ${product.name} solo tiene ${safeStock} ud(s) en sistema (solicitando ${nextQty}). El stock quedará en 0.`,
        type: 'warning',
      });
    } else if (safeStock <= 5) {
      setPosAlert({ message: `¡Aviso! Quedan pocas unidades de ${product.name} (Stock: ${safeStock})`, type: 'warning' });
    }
    setCart(prev => {
      const exists = prev.find(item => item.id === product.id);
      if (exists) return prev.map(item => item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item);
      return [...prev, { ...product, stock: safeStock, price: getPrice(product, priceLevel), regularPrice: getLevelPrice(product, priceLevel), isCustomPrice: getCustomPrice(product) !== null, quantity: 1, discount: 0, note: '' }];
    });
  };

  const checkProductCompliance = (product: any): boolean => {
    const todayIso = toDayKey(new Date());
    const expStr = String(product?.expirationDate || '').trim().slice(0, 10);
    if (expStr && (hasFeature('expirationBatch') || hasFeature('pharmacyRx'))) {
      if (expStr <= todayIso) {
        setPosAlert({
          message: `Producto vencido (${expStr}): "${product.name}" no debe venderse.`,
          type: 'error',
        });
        return false;
      }
      const diffDays = Math.round(
        (new Date(`${expStr}T12:00:00`).getTime() - new Date(`${todayIso}T12:00:00`).getTime()) / (1000 * 60 * 60 * 24)
      );
      if (diffDays <= 30) {
        setPosAlert({
          message: `Aviso de vencimiento: "${product.name}" vence el ${expStr} (en ${diffDays} días).`,
          type: 'warning',
        });
      }
    }
    if (product?.requiresPrescription && hasFeature('pharmacyRx')) {
      setPosAlert({
        message: `"${product.name}" requiere receta médica. Verifica o registra la referencia de receta.`,
        type: 'warning',
      });
    }
    return true;
  };

  const selectProductForEntry = (product: any) => {
    if (!checkProductCompliance(product)) return;
    setPendingItem(product);
    setSearchTerm(product.name);
    setPendingQuantity(1);
    setPendingPrice(getPrice(product, priceLevel));
    if (hasFeature('imeiWarranty')) {
      if (!saleImei && product.imeiSerial) setSaleImei(String(product.imeiSerial));
      if (!saleWarrantyDays && Number(product.warrantyDays) > 0) setSaleWarrantyDays(String(product.warrantyDays));
    }
  };

  const addPendingToCart = () => {
    if (!pendingItem) return;
    if (!checkProductCompliance(pendingItem)) return;

    const cleanQty = isFractionalUnit(pendingItem.unitOfMeasure) || hasFeature('fractionalUnits')
      ? Math.max(0.01, roundMoney(Number(pendingQuantity) || 1))
      : Math.max(1, Math.round(Number(pendingQuantity) || 1));

    const safeStock = Math.max(0, Number(pendingItem.stock) || 0);
    const existingQty = Number(cart.find(item => item.id === pendingItem.id)?.quantity) || 0;
    const totalRequested = roundMoney(existingQty + cleanQty);
    if (safeStock <= 0) {
      setPosAlert({
        message: `Sin stock en sistema para ${pendingItem.name} (0 uds). El stock no bajará de 0.`,
        type: 'warning',
      });
    } else if (totalRequested > safeStock) {
      setPosAlert({
        message: `Aviso: ${pendingItem.name} tiene ${safeStock} ud(s) en inventario (llevas ${totalRequested}). El stock quedará en 0.`,
        type: 'warning',
      });
    } else if (safeStock <= 5) {
      setPosAlert({ message: `Aviso: quedan pocas unidades de ${pendingItem.name} (Stock: ${safeStock})`, type: 'warning' });
    }
    
    // Si el cajero cambia el precio a mano, deja de ser el precio único del cliente.
    const isCustomPrice = getCustomPrice(pendingItem) === pendingPrice;
    const regularPrice = getLevelPrice(pendingItem, priceLevel);

    setCart(prev => {
      const exists = prev.find(item => item.id === pendingItem.id);
      if (exists) {
        return prev.map(item => item.id === pendingItem.id ? { ...item, quantity: roundMoney(item.quantity + cleanQty), price: pendingPrice, regularPrice, isCustomPrice } : item);
      }
      return [...prev, { ...pendingItem, price: pendingPrice, regularPrice, isCustomPrice, quantity: cleanQty, discount: 0, note: '' }];
    });
    
    setPendingItem(null);
    setSearchTerm('');
    setPendingQuantity(1);
    setPendingPrice(0);
    searchInputRef.current?.focus();
  };

  const handleRemove = (id: number) => {
    const item = cart.find(i => i.id === id);
    if (item && currentUser && (userData?.companyId || 'local')) {
      logAuditEvent(
        userData?.companyId || 'local',
        currentUser.uid || currentUser.id,
        userData?.name || 'Usuario Local',
        'Producto Eliminado',
        `Se eliminó ${item.name} del carrito actual.`,
        'warning'
      );
    }
    setCart(cart.filter(item => item.id !== id));
  };
  const updateQuantity = (id: number, delta: number) => {
    // Las órdenes de reparación son una sola unidad; productos por peso/medida permiten pasos decimales.
    setCart(cart.map(item => {
      if (item.id !== id || item.isRepair) return item;
      const fractional = isFractionalUnit(item.unitOfMeasure);
      const step = fractional ? delta * 0.5 : delta;
      const minQty = fractional ? 0.25 : 1;
      return { ...item, quantity: Math.max(minQty, roundMoney((Number(item.quantity) || 1) + step)) };
    }));
  };

  const handlePrintQuote = async () => {
    if (cart.length === 0) return;
    const now = new Date();
    const dateStr = toDayKey(now);
    const quotePayload = {
      date: dateStr,
      time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      validDays: 15,
      validUntil: addDaysToIsoDate(dateStr, 15),
      status: 'pending' as const,
      items: cart,
      subtotal,
      tax,
      deliveryFee: deliveryFeeVal,
      total,
      client: clientName.trim() || 'Público General',
      customerId: selectedCustomerId || null,
      clientRnc: clientRnc.trim(),
      clientPhone: clientPhone.trim(),
      address: clientAddress.trim(),
      note: saleNote.trim(),
      vehiclePlate: vehiclePlate.trim(),
      createdBy: currentUser?.name || userData?.name || 'Caja',
    };

    try {
      const saved = await addQuote(effectiveCompanyId, quotePayload);
      setPosAlert({ message: `Cotización #${saved.id} guardada en Ventas > Cotizaciones.`, type: 'success' });
    } catch {
      /* continúa con impresión aunque falle guardado */
    }

    printQuoteTicket(
      {
        items: cart,
        subtotal,
        tax,
        deliveryFee: deliveryFeeVal,
        total,
        client: clientName.trim(),
        clientRnc: clientRnc.trim(),
        clientPhone: clientPhone.trim(),
        address: clientAddress.trim(),
        note: saleNote.trim(),
        vehiclePlate: vehiclePlate.trim(),
        validDays: 15,
      },
      {
        companyName: userData?.companyName,
        address: userData?.address,
        phone: userData?.phone,
        taxId: userData?.taxId,
        cashierName: currentUser?.name || userData?.name || 'Caja',
        currency,
      }
    );
  };

  const applyModifier = (e: React.FormEvent) => {
    e.preventDefault();
    if (modifierItem) {
      if (modifierItem.discount && modifierItem.discount > 0 && currentUser && (userData?.companyId || 'local')) {
        logAuditEvent(
          userData?.companyId || 'local',
          currentUser.uid || currentUser.id,
          userData?.name || 'Usuario Local',
          'Descuento Aplicado',
          `Se aplicó un descuento del ${modifierItem.discount}% a ${modifierItem.name}.`,
          'warning'
        );
      }
      setCart(cart.map(item => item.id === modifierItem.id ? modifierItem : item));
      setModifierItem(null);
    }
  };

  const confirmPaymentFromModal = () => {
    let finalCash = parseFloat(amountReceived);
    if (paymentMethod === 'Efectivo' && (!amountReceived || isNaN(finalCash) || finalCash < total)) {
      finalCash = total;
    }
    setIsPaymentModalOpen(false);
    processPayment(paymentMethod === 'Efectivo' ? finalCash : undefined, paymentMethod);
  };

  const processPayment = (
    cashReceived?: number,
    method: string = 'Efectivo',
    creditInfo?: { downPayment: number; downPaymentMethod: PaymentChannel }
  ) => {
    if (invoiceType === 'credito' && !clientRnc) {
      setPosAlert({ message: 'Para Crédito Fiscal es obligatorio ingresar el RNC / Cédula del cliente.', type: 'error' });
      return;
    }

    const isCreditMethod = method === 'Crédito';
    if (isCreditMethod && !clientName.trim()) {
      setPosAlert({ message: 'Para registrar una venta a Crédito es obligatorio identificar al cliente.', type: 'error' });
      return;
    }

    if (method === 'Efectivo' && cashReceived !== undefined && cashReceived < total) {
      setPosAlert({ message: `El monto recibido (${currency}${cashReceived.toFixed(2)}) es menor al total de la compra (${currency}${total.toFixed(2)}).`, type: 'error' });
      return;
    }

    if (!isCreditMethod && cashReceived) setQuickCash(cashReceived);
    else setQuickCash(null);
    setIsCheckoutOpen(true);
    setCheckoutStep('processing');
    
    setTimeout(() => {
      setCheckoutStep('success');

      let generatedNcf = '';
      if (invoiceType === 'consumo' || invoiceType === 'credito') {
        try {
          const settingsStr = localStorage.getItem('schopy_store_settings');
          let settings = settingsStr ? JSON.parse(settingsStr) : {};
          if (invoiceType === 'credito') {
            const seq = settings.ncfCreditoSequence || 1;
            generatedNcf = `B01${String(seq).padStart(8, '0')}`;
            settings.ncfCreditoSequence = seq + 1;
          } else {
            const seq = settings.ncfConsumoSequence || 1;
            generatedNcf = `B02${String(seq).padStart(8, '0')}`;
            settings.ncfConsumoSequence = seq + 1;
          }
          localStorage.setItem('schopy_store_settings', JSON.stringify(settings));
        } catch (e) {
          console.error('Error generando NCF', e);
        }
      }

      const saleDateStr = isVoucherMode ? saleDate : toDayKey(new Date());
      const saleTimeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const paidNow = isCreditMethod ? roundMoney(Math.max(0, Math.min(total, creditInfo?.downPayment || 0))) : total;
      const balanceDue = isCreditMethod ? roundMoney(Math.max(0, total - paidNow)) : 0;
      const creditStatus = isCreditMethod
        ? balanceDue <= 0.01
          ? 'paid'
          : paidNow > 0
          ? 'partial'
          : 'pending'
        : 'paid';

      const newSale: any = {
        id: `TRX-${Math.floor(100000 + Math.random() * 900000)}`,
        items: [...cart],
        total,
        client: clientName.trim(),
        customerId: selectedCustomerId || null,
        clientRnc,
        clientPhone: clientPhone.trim(),
        ncf: generatedNcf,
        invoiceType,
        address: clientAddress,
        note: saleNote,
        paymentMethod: method,
        isCredit: isCreditMethod,
        creditCustomerId: isCreditMethod ? selectedCustomerId || null : null,
        amountPaid: paidNow,
        balanceDue: balanceDue <= 0.01 ? 0 : balanceDue,
        creditStatus,
        dueDate: null,
        creditTermDays: null,
        creditPayments:
          isCreditMethod && paidNow > 0
            ? [
                {
                  id: `ABP-${Date.now()}`,
                  date: saleDateStr,
                  time: saleTimeStr,
                  amount: paidNow,
                  method: creditInfo?.downPaymentMethod || 'Efectivo',
                  receivedBy: currentUser?.name || userData?.name || 'Caja',
                  note: 'Abono inicial en POS',
                  isDownPayment: true,
                },
              ]
            : [],
        voucherDocument: isVoucherMode ? voucherDocument : null,
        mechanicId: selectedMechanic || null,
        priceLevel,
        vehiclePlate: hasFeature('vehicleCompatibility') ? vehiclePlate.trim() : '',
        saleImei: hasFeature('imeiWarranty') ? saleImei.trim() : '',
        saleWarrantyDays: hasFeature('imeiWarranty') ? (parseInt(saleWarrantyDays, 10) || 0) : 0,
        prescriptionRef: hasFeature('pharmacyRx') ? prescriptionRef.trim() : '',
        deliveryDriver: hasFeature('delivery') ? deliveryDriver.trim() : '',
        deliveryFee: hasFeature('delivery') ? deliveryFeeVal : 0,
        // Solo el comprobante elige fecha; el POS puede llevar abierto desde ayer.
        date: saleDateStr,
        time: saleTimeStr,
      };
      setLastCompletedSale(newSale);
      setSalesHistory([newSale, ...salesHistory]);

      // Órdenes de reparación cobradas en esta venta: se marcan entregadas al guardar.
      const repairIds: string[] = cart.filter(item => item.isRepair && item.repairId).map(item => String(item.repairId));
      const markRepairs = () => {
        repairIds.forEach(repairId => {
          markRepairDelivered(repairId, newSale.id).catch(err => console.error('Error marcando reparación entregada:', err));
        });
      };

      // Guardar en Firestore para sincronización
      if (effectiveCompanyId) {
        const saving = addSale(effectiveCompanyId, newSale);
        if (repairIds.length > 0) {
          Promise.resolve(saving).then(markRepairs).catch(err => console.error('Error guardando venta:', err));
        }
      } else if (repairIds.length > 0) {
        markRepairs();
      }

      // Resta atómica: no depende de la lista en pantalla (que puede estar desactualizada)
      cart.forEach(item => {
        if (item.isRepair) return; // Los servicios de reparación no tocan inventario
        const invItem = inventory.find(i => i.id === item.id);
        const qty = Number(item.quantity) || 0;
        if (invItem && qty > 0) {
          adjustInventoryStock(invItem.id, -qty).catch(err => console.error('Error descontando stock:', err));
        }
      });

      const shouldOpenDrawer =
        (method === 'Efectivo') ||
        (isCreditMethod && paidNow > 0 && creditInfo?.downPaymentMethod === 'Efectivo');
      if (shouldOpenDrawer && userData?.autoOpenDrawer && userData?.printerName) {
        handleOpenDrawer();
      }

      if (currentUser && (userData?.companyId || 'local')) {
        logAuditEvent(
          userData?.companyId || 'local',
          currentUser.uid || currentUser.id,
          userData?.name || 'Usuario Local',
          isCreditMethod ? 'Venta a Crédito Registrada' : 'Venta Completada',
          isCreditMethod
            ? `Venta a Crédito #${newSale.id} para ${newSale.client} por ${currency}${newSale.total.toFixed(2)}. Abono inicial: ${currency}${paidNow.toFixed(2)}, Saldo pendiente: ${currency}${balanceDue.toFixed(2)}.`
            : `Venta #${newSale.id} por ${currency}${newSale.total.toFixed(2)} (${newSale.paymentMethod}). ${newSale.items.length} productos.`,
          'info'
        );
      }
    }, 400);
  };

  const handleOpenDrawer = async () => {
    if (userData?.printerName) {
      try {
        await invoke('open_cash_drawer', { printerName: userData.printerName });
      } catch (e: any) {
        console.error('Error abriendo caja:', e);
        setPosAlert({ message: 'Error al abrir la caja registradora: ' + (e.message || e), type: 'error' });
      }
    } else {
      console.warn('No hay impresora configurada para abrir la caja');
      setPosAlert({ message: 'Atención: No hay ninguna impresora configurada para abrir la caja. Ve a Configuración para asignar una.', type: 'error' });
    }
  };

  const finishSale = () => {
    setSelectedMechanic('');
    setCart([]);
    setQuickCash(null);
    setLastCompletedSale(null);
    setClientName('');
    setSelectedCustomerId('');
    setClientRnc('');
    setClientPhone('');
    setInvoiceType(isVoucherMode ? 'consumo' : 'ticket');
    setClientAddress('');
    setSaleNote('');
    setVoucherDocument('');
    setPaymentMethod('Efectivo');
    setIsCreditSaleMode(false);
    setCreditDownPayment('');
    setVehiclePlate('');
    setSaleImei('');
    setSaleWarrantyDays('');
    setPrescriptionRef('');
    setDeliveryDriver('');
    setDeliveryFee('');
    setIsCheckoutOpen(false);
    setTimeout(() => searchInputRef.current?.focus(), 100);
  };

  const handlePrintTicket = () => {
    // Tomamos la venta recién completada o la más reciente del historial
    const lastSale = lastCompletedSale || salesHistory[0];
    if (!lastSale) return;

    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    document.body.appendChild(iframe);
    
    const printDocument = iframe.contentWindow?.document;
    if (!printDocument) {
      document.body.removeChild(iframe);
      return;
    }

    let itemsHtml = '';
    lastSale.items.forEach((item: any) => {
      const unitTag = item.unitOfMeasure && item.unitOfMeasure !== 'Unidad' ? ` ${item.unitOfMeasure}` : '';
      const metaParts = [
        item.size ? `Talla ${item.size}` : '',
        item.color || '',
        item.imeiSerial ? `IMEI ${item.imeiSerial}` : '',
      ].filter(Boolean);
      const itemTotal = ((item.price * item.quantity) * (1 - (item.discount || 0)/100)).toFixed(2);
      itemsHtml += `
        <tr>
          <td style="padding: 4px 0; font-size: 12px; vertical-align: top; white-space: nowrap;">${item.quantity}${unitTag}</td>
          <td style="padding: 4px 5px; font-size: 12px;">${item.name}${metaParts.length ? `<br><small>${metaParts.join(' / ')}</small>` : ''}${item.discount ? ` <br><small>(-${item.discount}%)</small>` : ''}</td>
          <td style="padding: 4px 0; text-align: right; font-size: 12px; vertical-align: top;">${currency}${itemTotal}</td>
        </tr>
      `;
    });

    const companyName = userData?.companyName || 'Mi Negocio';
    const logoUrl = userData?.logoUrl || '';
    const address = userData?.address || '';
    const phone = userData?.phone || '';
    const taxId = userData?.taxId || '';
    const footer = userData?.ticketFooter || '¡Gracias por su compra!';
    const cashierName = currentUser?.name || 'Caja';

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Ticket de Compra - ${lastSale.id}</title>
        <style>
          @page { margin: 0; size: 80mm auto; }
          body { 
            font-family: 'Courier New', Courier, monospace; 
            width: 72mm; /* Leave a small margin for 80mm printers */
            margin: 0 auto; 
            padding: 10px 4mm; 
            color: #000; 
            font-size: 12px; 
            line-height: 1.2;
          }
          .center { text-align: center; }
          .bold { font-weight: bold; }
          .row { display: flex; justify-content: space-between; margin-bottom: 4px; }
          .line { border-top: 1px dashed #000; margin: 8px 0; }
          .logo { max-width: 52mm; max-height: 22mm; width: auto; height: auto; object-fit: contain; margin: 0 auto 8px; display: block; border-radius: 6px; filter: grayscale(100%) contrast(1.15); }
          table { width: 100%; border-collapse: collapse; }
          .footer { text-align: center; margin-top: 15px; font-size: 11px; }
        </style>
      </head>
      <body>
        <div class="center">
          ${logoUrl ? `<img src="${logoUrl}" class="logo" alt="Logo" />` : `<img src="/app-icon.png" class="logo" style="width: 54px; height: 54px;" alt="Logo" />`}
          <div class="center bold" style="font-size: 16px; margin-bottom: 5px;">${companyName}</div>
          <div class="center">${address}</div>
          <div class="center">Tel: ${phone}</div>
          ${taxId ? `<div class="center">ID/RNC: ${taxId}</div>` : ''}
        </div>
        
        <div class="line"></div>
        <div class="row"><span>Fecha: ${lastSale.date}</span><span>${lastSale.time}</span></div>
        <div class="row"><span>Ticket: #${lastSale.id}</span></div>
        <div class="row"><span>Cajero: ${cashierName}</span></div>
        ${lastSale.ncf ? `<div class="row"><span class="bold">NCF:</span><span class="bold">${lastSale.ncf}</span></div>` : ''}
        ${lastSale.ncf ? `<div class="row"><span>Tipo:</span><span>${lastSale.invoiceType === 'credito' ? 'Crédito Fiscal' : 'Consumo'}</span></div>` : ''}
        ${lastSale.client || lastSale.clientRnc || lastSale.clientPhone ? '<div class="line"></div>' : ''}
        ${lastSale.client ? `<div class="row"><span>Cliente:</span><span>${lastSale.client}</span></div>` : ''}
        ${lastSale.clientRnc ? `<div class="row"><span>RNC/Cédula:</span><span>${lastSale.clientRnc}</span></div>` : ''}
        ${lastSale.clientPhone ? `<div class="row"><span>Teléfono:</span><span>${lastSale.clientPhone}</span></div>` : ''}
        ${lastSale.vehiclePlate ? `<div class="row"><span>Vehículo/Placa:</span><span>${lastSale.vehiclePlate}</span></div>` : ''}
        ${lastSale.saleImei ? `<div class="row"><span>IMEI/Serie:</span><span>${lastSale.saleImei}</span></div>` : ''}
        ${Number(lastSale.saleWarrantyDays) > 0 ? `<div class="row"><span>Garantía:</span><span>${lastSale.saleWarrantyDays} días</span></div>` : ''}
        ${lastSale.prescriptionRef ? `<div class="row"><span>Receta/ARS:</span><span>${lastSale.prescriptionRef}</span></div>` : ''}
        ${lastSale.deliveryDriver ? `<div class="row"><span>Delivery:</span><span>${lastSale.deliveryDriver}</span></div>` : ''}
        <div class="line"></div>

        <table>
          <tr style="border-bottom: 1px dashed #000;">
            <th style="text-align: left; padding-bottom: 4px;">Cant</th>
            <th style="text-align: left; padding-bottom: 4px;">Descripción</th>
            <th style="text-align: right; padding-bottom: 4px;">Importe</th>
          </tr>
          ${itemsHtml}
        </table>

        <div class="line"></div>
        ${Number(lastSale.deliveryFee) > 0 ? `<div class="row"><span>Envío / Delivery</span><span>${currency}${Number(lastSale.deliveryFee).toFixed(2)}</span></div>` : ''}
        <div class="row bold" style="font-size: 14px;">
          <span>TOTAL</span>
          <span>${currency}${lastSale.total.toFixed(2)}</span>
        </div>
        <div class="row" style="margin-top: 5px;">
          <span>Método de Pago</span>
          <span>${lastSale.paymentMethod}</span>
        </div>
        ${isCreditSale(lastSale) ? `
        <div class="line"></div>
        <div class="center bold" style="margin-bottom: 4px;">*** VENTA A CRÉDITO ***</div>
        <div class="row"><span>Abono Inicial:</span><span>${currency}${getSalePaidAmount(lastSale).toFixed(2)}</span></div>
        <div class="row bold" style="font-size: 13px;"><span>SALDO PENDIENTE:</span><span>${currency}${getSaleBalanceDue(lastSale).toFixed(2)}</span></div>
        ${lastSale.dueDate ? `<div class="row"><span>Fecha Límite:</span><span>${lastSale.dueDate}</span></div>` : ''}
        ${lastSale.creditReference ? `<div class="row"><span>Referencia:</span><span>${lastSale.creditReference}</span></div>` : ''}
        <div class="center" style="margin-top: 18px; font-size: 11px;">
          <div>___________________________</div>
          <div>Firma del Cliente</div>
        </div>
        ` : ''}
        
        <div class="line"></div>
        <div class="footer">
          <p style="margin: 0 0 5px 0;">${footer}</p>
          <p style="margin: 0; color: #555;">Schopy POS System</p>
        </div>
      </body>
      </html>
    `;

    printDocument.write(html);
    printDocument.close();
    
    // Llamar al print dialog usando el window del iframe (espera breve para que decodifique el logo)
    const win = iframe.contentWindow;
    if (win) {
      setTimeout(() => {
        win.focus();
        win.print();
      }, 120);
    }
    
    setTimeout(() => {
      if (document.body.contains(iframe)) {
        document.body.removeChild(iframe);
      }
    }, 5000);
  };

  const clearCart = () => {
    if (cart.length > 0 && currentUser && (userData?.companyId || 'local')) {
      logAuditEvent(
        userData?.companyId || 'local',
        currentUser.uid || currentUser.id,
        userData?.name || 'Usuario Local',
        'Carrito Cancelado',
        `Se canceló una venta en progreso de ${currency}${total.toFixed(2)} con ${cart.length} productos.`,
        'warning'
      );
    }
    setCart([]);
  };

  const openPaymentModal = (forcedMethod?: PaymentChannel) => {
    if (forcedMethod) {
      setPaymentMethod(forcedMethod);
    }
    setAmountReceived('');
    setIsPaymentModalOpen(true);
  };

  const handleCheckoutTrigger = () => {
    if (cart.length === 0) return;
    if (isCreditSaleMode) {
      if (!clientName.trim()) {
        setPosAlert({
          message: 'Indica o selecciona un cliente en el formulario para registrar la venta a crédito.',
          type: 'error',
        });
        clientNameInputRef.current?.focus();
        return;
      }
      const parsedDown = creditDownPayment.trim() === '' ? 0 : roundMoney(parseFloat(creditDownPayment));
      if (!Number.isFinite(parsedDown) || parsedDown < 0) {
        setPosAlert({ message: 'El abono inicial debe ser un número válido (0 o mayor).', type: 'error' });
        return;
      }
      if (parsedDown > total + 0.01) {
        setPosAlert({
          message: `El abono inicial (${currency}${parsedDown.toFixed(2)}) no puede superar el total (${currency}${total.toFixed(2)}).`,
          type: 'error',
        });
        return;
      }
      processPayment(parsedDown, 'Crédito', {
        downPayment: Math.min(parsedDown, total),
        downPaymentMethod: paymentMethod,
      });
      return;
    }
    openPaymentModal(paymentMethod);
  };

  const handlePauseSale = () => {
    if (cart.length > 0) {
      setHeldCarts([...heldCarts, cart]);
      setCart([]);
    }
  };

  const handleResumeSale = () => {
    if (heldCarts.length > 0) {
      const current = cart.length > 0 ? cart : null;
      const lastHeld = heldCarts[heldCarts.length - 1];
      setCart(lastHeld);
      const newHeld = heldCarts.slice(0, -1);
      if (current) newHeld.push(current);
      setHeldCarts(newHeld);
    }
  };

  const cartItemCount = cart.reduce((acc, item) => acc + (Number(item.quantity) || 0), 0);
  const searchIsRepairCode = repairsEnabled && isRepairBarcode(searchTerm);

  return (
    <div className="pos-root">
      {/* Toast Notification Area */}
      {posAlert && (
        <div style={{ position: 'absolute', top: '16px', left: '50%', transform: 'translateX(-50%)', zIndex: 10000 }}>
          <Toast message={posAlert.message} type={posAlert.type} onClose={() => setPosAlert(null)} />
        </div>
      )}

      {/* Barra operativa superior unificada al ras (sin duplicar el titular de TopNav) */}
      <div className="pos-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-primary)' }}>Caja #1</span>
            <span style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>Turno Matutino</span>
          </div>
          <span style={{ width: '1px', height: '14px', background: 'var(--border-medium)', flexShrink: 0 }} aria-hidden="true" />
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <span className="pos-shortcut"><kbd className="pos-kbd">F2</kbd> Buscar</span>
            <span className="pos-shortcut"><kbd className="pos-kbd">ESC</kbd> Cancelar</span>
            <span className="pos-shortcut"><kbd className="pos-kbd">Enter</kbd> Cobrar</span>
            {voiceCtx?.isEnabled && (
              <span className="pos-shortcut"><kbd className="pos-kbd">F4</kbd> Voz IA</span>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {voiceCtx && voiceCtx.isEnabled && (
            <button
              type="button"
              onClick={voiceCtx.toggleListening}
              className="pos-tool-btn"
              style={
                voiceCtx.isListening
                  ? { background: 'var(--accent-danger)', borderColor: 'var(--accent-danger)', color: '#FFFFFF' }
                  : { borderColor: 'var(--accent-primary)', color: 'var(--pos-accent-text)' }
              }
              title="Hablar por micrófono para vender, consultar inventario o pedir ayuda (F4)"
            >
              {voiceCtx.isListening ? <MicOff size={14} /> : <Mic size={14} />}
              {voiceCtx.isListening ? 'Escuchando...' : 'Voz IA (F4)'}
            </button>
          )}

          {!isVoucherMode ? (
            hasPremium('voucherNCF') && (
              <button
                type="button"
                className="pos-tool-btn"
                onClick={(e) => {
                  if (cart.length > 0) {
                    e.preventDefault();
                    (window as any).showPosExitWarning && (window as any).showPosExitWarning('/voucher-pos');
                  } else {
                    navigate('/voucher-pos');
                  }
                }}
                title="Ir a Venta con Comprobante"
              >
                <FileText size={14} /> Comprobante
              </button>
            )
          ) : (
            <button
              type="button"
              className="pos-tool-btn"
              onClick={(e) => {
                if (cart.length > 0) {
                  e.preventDefault();
                  (window as any).showPosExitWarning && (window as any).showPosExitWarning('/pos');
                } else {
                  navigate('/pos');
                }
              }}
              title="Ir a Venta Normal"
            >
              <ShoppingCart size={14} /> Venta Normal
            </button>
          )}

          {hasFeature('quotes') && (
            <button
              type="button"
              className="pos-tool-btn"
              onClick={handlePrintQuote}
              disabled={cart.length === 0}
              title="Imprimir cotización / presupuesto sin descontar inventario"
            >
              <ClipboardList size={14} /> Cotizar
            </button>
          )}

          <button type="button" className="pos-tool-btn" onClick={handleOpenDrawer}>
            <Banknote size={14} /> Abrir Caja
          </button>

          <button
            type="button"
            className="pos-tool-btn"
            onClick={(e) => {
              if (cart.length > 0) {
                e.preventDefault();
                (window as any).showPosExitWarning && (window as any).showPosExitWarning('/sales-history');
              } else {
                navigate('/sales-history');
              }
            }}
            title="Ir al Historial"
          >
            <History size={14} /> Historial
          </button>

          {heldCarts.length > 0 && (
            <button type="button" className="pos-tool-btn pos-tool-btn-primary" onClick={handleResumeSale}>
              <PlayCircle size={14} /> Retomar ({heldCarts.length})
            </button>
          )}

          <button type="button" className="pos-tool-btn" onClick={handlePauseSale} disabled={cart.length === 0}>
            <PauseCircle size={14} /> Pausar
          </button>
        </div>
      </div>

      {/* Área principal continua separada por una única línea vertical de 1px */}
      <div className="pos-layout">

        {/* ===================== COLUMNA IZQUIERDA (PLANA, SIN TARJETA) ===================== */}
        <div className="pos-left-col">

          {/* Formulario completo de la venta (ARRIBA de la barra de búsqueda) */}
          <div style={{ borderBottom: '1px solid var(--border-medium)', flexShrink: 0, position: 'relative', zIndex: 85 }}>
            {/* Cabecera del formulario */}
            <div
              style={{
                padding: '7px 18px',
                borderBottom: isFormExpanded ? '1px solid var(--border-light)' : 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
                flexWrap: 'wrap',
                background: 'var(--pos-strip-bg)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', minWidth: 0 }}>
                <span style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>Datos de la venta</span>
                {!isFormExpanded && (
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    <span>{clientName.trim() || 'Público General'}</span>
                    <span>{priceLevel === 'frequent' ? 'Tarifa Frecuente' : priceLevel === 'wholesale' ? 'Tarifa Mayorista' : 'Tarifa General'}</span>
                    <strong style={{ color: isCreditSaleMode ? 'var(--pos-credit-text)' : 'var(--text-primary)' }}>
                      {isCreditSaleMode ? 'Crédito' : 'Contado'}
                    </strong>
                  </div>
                )}
                {selectedCustomer && (
                  <span style={{ fontSize: '0.73rem', color: 'var(--accent-success)', fontWeight: 700 }}>
                    Cliente registrado{customPriceCount > 0 ? ` (${customPriceCount} precio único)` : ''}
                  </span>
                )}
                {selectedCustomerDebt > 0 && (
                  <span className="pos-num" style={{ fontSize: '0.73rem', color: 'var(--pos-credit-text)', fontWeight: 700 }}>
                    Saldo pendiente: {currency}{selectedCustomerDebt.toFixed(2)}
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {clientName.trim().length >= 2 && !selectedCustomerId && (
                  <button
                    type="button"
                    onClick={handleQuickSaveCustomer}
                    disabled={isSavingQuickCustomer}
                    className="pos-tool-btn"
                    style={{ height: '25px', padding: '0 9px', fontSize: '0.72rem', color: 'var(--pos-accent-text)', borderColor: 'var(--accent-primary)' }}
                    title="Guardar este cliente en el directorio"
                  >
                    <UserPlus size={12} /> {isSavingQuickCustomer ? 'Guardando...' : 'Guardar cliente'}
                  </button>
                )}
                {(clientName || clientRnc || clientPhone || clientAddress || saleNote || isCreditSaleMode || selectedMechanic) && (
                  <button
                    type="button"
                    onClick={resetSaleForm}
                    style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '0.73rem', fontWeight: 600, color: 'var(--text-secondary)', padding: '2px 6px' }}
                    title="Limpiar datos del formulario"
                  >
                    Limpiar
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsFormExpanded(v => !v)}
                  aria-expanded={isFormExpanded}
                  style={{ background: 'transparent', border: 'none', cursor: 'pointer', fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '2px 4px' }}
                >
                  {isFormExpanded ? 'Contraer' : 'Expandir'}
                  {isFormExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
              </div>
            </div>

            {isFormExpanded && (
              <>
                <div style={{ padding: '10px 18px 12px', display: 'flex', flexDirection: 'column', gap: '8px', background: 'var(--pos-surface)' }}>
                  {/* Fila 1: Cliente, RNC/Cédula, Teléfono, Nivel de Precio */}
                  <div className="pos-form-row-1">
                    {/* Cliente (desplegable hacia abajo sobre la barra de búsqueda) */}
                    <div style={{ position: 'relative' }}>
                      <label className="pos-form-label" style={{ color: isCreditSaleMode && !clientName.trim() ? 'var(--pos-credit-text)' : 'var(--text-secondary)' }}>
                        Cliente{isCreditSaleMode ? ' *' : ''}
                      </label>
                      <input
                        ref={clientNameInputRef}
                        type="text"
                        placeholder={isCreditSaleMode ? 'Nombre del cliente (requerido)' : 'Público General'}
                        value={clientName}
                        onChange={e => {
                          setClientName(e.target.value);
                          setSelectedCustomerId('');
                          setShowCustomerList(true);
                        }}
                        onFocus={() => setShowCustomerList(true)}
                        onBlur={() => setShowCustomerList(false)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            if (showCustomerList && customerSuggestions.length > 0 && !selectedCustomerId) {
                              selectCustomer(customerSuggestions[0]);
                            }
                          } else if (e.key === 'Escape') {
                            e.stopPropagation();
                            setShowCustomerList(false);
                          }
                        }}
                        className="pos-input"
                        style={{
                          borderColor: isCreditSaleMode && !clientName.trim() ? 'var(--pos-credit-solid)' : 'var(--border-medium)',
                        }}
                      />
                      {showCustomerList && !selectedCustomerId && customerSuggestions.length > 0 && (
                        <div style={{ position: 'absolute', top: 'calc(100% + 4px)', left: 0, width: 'max(100%, 310px)', zIndex: 120, background: 'var(--pos-surface)', border: '1px solid var(--border-medium)', borderRadius: '8px', boxShadow: 'var(--shadow-lg)', overflow: 'hidden' }}>
                          {customerSuggestions.map(customer => {
                            const priceCount = Object.keys(customer.customPrices || {}).length;
                            return (
                              <div
                                key={customer.id}
                                onMouseDown={e => { e.preventDefault(); selectCustomer(customer); }}
                                onMouseEnter={e => e.currentTarget.style.background = 'var(--pos-row-hover)'}
                                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                                style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                              >
                                <div style={{ minWidth: 0 }}>
                                  <div style={{ fontWeight: 600, fontSize: '0.84rem', color: 'var(--text-primary)' }}>{customer.name}</div>
                                  <div className="pos-num" style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                                    {[customer.documentId, customer.phone].filter(Boolean).join(' — ') || 'Sin documento'}
                                  </div>
                                </div>
                                {priceCount > 0 && <CustomPriceBadge />}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* RNC / Cédula */}
                    <div style={{ position: 'relative' }} data-ignore-pos-enter="true">
                      <label className="pos-form-label" style={{ color: isVoucherMode && invoiceType === 'credito' && !clientRnc ? 'var(--accent-danger)' : 'var(--text-secondary)' }}>
                        RNC / Cédula{isVoucherMode && invoiceType === 'credito' ? ' *' : ''}
                      </label>
                      <input
                        type="text"
                        placeholder="000-0000000-0"
                        value={clientRnc}
                        onChange={e => {
                          const val = e.target.value;
                          setClientRnc(val);
                          const clean = val.replace(/[^0-9]/g, '');
                          const registered = clean.length >= 9
                            ? customers.find(c => (c.documentId || '').replace(/[^0-9]/g, '') === clean)
                            : null;
                          if (registered) {
                            selectCustomer(registered);
                            return;
                          }
                          setSelectedCustomerId('');
                          if (clean.length === 9 || clean.length === 11) {
                            lookupRnc(clean);
                          }
                        }}
                        className="pos-input pos-num"
                        style={{ borderColor: invoiceType === 'credito' && !clientRnc ? 'var(--accent-danger)' : 'var(--border-medium)' }}
                      />
                      {isSearchingRnc && <div style={{ position: 'absolute', right: '8px', bottom: '8px', fontSize: '10px', color: 'var(--pos-accent-text)' }}>...</div>}
                    </div>

                    {/* Teléfono */}
                    <div data-ignore-pos-enter="true">
                      <label className="pos-form-label">
                        <Phone size={11} /> Teléfono
                      </label>
                      <input
                        type="text"
                        placeholder="809-000-0000"
                        value={clientPhone}
                        onChange={e => setClientPhone(e.target.value)}
                        className="pos-input pos-num"
                      />
                    </div>

                    {/* Nivel de Precio */}
                    <div>
                      <label className="pos-form-label">Nivel de Precio</label>
                      <div className="pos-segment" style={{ gridTemplateColumns: '0.88fr 1.08fr 1.04fr' }}>
                        {[
                          { id: 'normal', label: 'General' },
                          { id: 'frequent', label: 'Frecuente' },
                          { id: 'wholesale', label: 'Mayorista' }
                        ].map((level) => (
                          <button
                            key={level.id}
                            type="button"
                            onClick={() => setPriceLevel(level.id as any)}
                            className={`pos-segment-btn${priceLevel === level.id ? ' is-active' : ''}`}
                          >
                            {level.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Fila 2: Condición (Contado | Crédito), Dirección y Nota */}
                  <div className="pos-form-row-2" data-ignore-pos-enter="true">
                    <div>
                      <label className="pos-form-label">Condición de venta</label>
                      <div
                        className="pos-segment"
                        style={{
                          gridTemplateColumns: '1fr 1fr',
                          borderColor: isCreditSaleMode ? 'var(--pos-credit-border)' : 'var(--border-medium)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setIsCreditSaleMode(false)}
                          className={`pos-segment-btn${!isCreditSaleMode ? ' is-active' : ''}`}
                        >
                          Contado
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setIsCreditSaleMode(true);
                            if (!clientName.trim()) {
                              setTimeout(() => clientNameInputRef.current?.focus(), 0);
                            }
                          }}
                          className={`pos-segment-btn${isCreditSaleMode ? ' is-active-credit' : ''}`}
                        >
                          Crédito
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="pos-form-label">
                        <MapPin size={11} /> Dirección
                      </label>
                      <input
                        type="text"
                        placeholder="Dirección o sector (opcional)"
                        value={clientAddress}
                        onChange={e => setClientAddress(e.target.value)}
                        className="pos-input"
                      />
                    </div>

                    <div>
                      <label className="pos-form-label">
                        <StickyNote size={11} /> Nota / Observación
                      </label>
                      <input
                        type="text"
                        placeholder="Observación de la venta..."
                        value={saleNote}
                        onChange={e => setSaleNote(e.target.value)}
                        className="pos-input"
                      />
                    </div>
                  </div>

                  {/* Fila adaptativa específica del rubro (solo si el negocio la usa) */}
                  {(hasFeature('vehicleCompatibility') ||
                    hasFeature('imeiWarranty') ||
                    hasFeature('pharmacyRx') ||
                    hasFeature('delivery')) && (
                    <div
                      data-ignore-pos-enter="true"
                      style={{
                        paddingTop: '8px',
                        borderTop: '1px solid var(--border-light)',
                        display: 'grid',
                        gridTemplateColumns: hasFeature('imeiWarranty') || hasFeature('delivery')
                          ? 'minmax(160px, 1.3fr) minmax(120px, 0.7fr)'
                          : 'minmax(0, 1fr)',
                        gap: '8px',
                        alignItems: 'end',
                      }}
                    >
                      {hasFeature('vehicleCompatibility') && (
                        <div>
                          <label className="pos-form-label">
                            <Car size={11} /> Vehículo / Placa (opcional)
                          </label>
                          <input
                            type="text"
                            placeholder="Ej. Toyota Corolla 2019 — Placa A849201"
                            value={vehiclePlate}
                            onChange={e => setVehiclePlate(e.target.value)}
                            className="pos-input"
                          />
                        </div>
                      )}

                      {hasFeature('imeiWarranty') && (
                        <>
                          <div>
                            <label className="pos-form-label">
                              <ShieldCheck size={11} /> IMEI / Serie del equipo
                            </label>
                            <input
                              type="text"
                              placeholder="15 dígitos o número de serie"
                              value={saleImei}
                              onChange={e => setSaleImei(e.target.value)}
                              className="pos-input pos-num"
                            />
                          </div>
                          <div>
                            <label className="pos-form-label">Garantía (días)</label>
                            <input
                              type="number"
                              min="0"
                              placeholder="Ej. 30, 90"
                              value={saleWarrantyDays}
                              onChange={e => setSaleWarrantyDays(e.target.value)}
                              className="pos-input pos-num"
                            />
                          </div>
                        </>
                      )}

                      {hasFeature('pharmacyRx') && (
                        <div>
                          <label className="pos-form-label">
                            <FileText size={11} /> Receta / Médico / ARS (opcional)
                          </label>
                          <input
                            type="text"
                            placeholder="Número de receta, médico o seguro ARS"
                            value={prescriptionRef}
                            onChange={e => setPrescriptionRef(e.target.value)}
                            className="pos-input"
                          />
                        </div>
                      )}

                      {hasFeature('delivery') && (
                        <>
                          <div>
                            <label className="pos-form-label">
                              <Truck size={11} /> Delivery / Mensajero (opcional)
                            </label>
                            <input
                              type="text"
                              placeholder="Nombre del mensajero o zona de entrega"
                              value={deliveryDriver}
                              onChange={e => setDeliveryDriver(e.target.value)}
                              className="pos-input"
                            />
                          </div>
                          <div>
                            <label className="pos-form-label">Envío / Flete ({currency})</label>
                            <input
                              type="text"
                              placeholder="0.00"
                              value={deliveryFee}
                              onChange={e => {
                                const val = e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.');
                                setDeliveryFee(val);
                              }}
                              className="pos-input pos-num"
                            />
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* Fila de comprobante fiscal (en modo Comprobante) */}
                  {isVoucherMode && (
                    <div
                      data-ignore-pos-enter="true"
                      style={{
                        paddingTop: '8px',
                        borderTop: '1px solid var(--border-light)',
                        display: 'grid',
                        gridTemplateColumns: 'minmax(150px, 1.1fr) minmax(130px, 0.9fr) minmax(125px, 0.85fr) minmax(150px, 1.15fr)',
                        gap: '8px',
                        alignItems: 'end',
                      }}
                    >
                      <div>
                        <label className="pos-form-label">Tipo de Comprobante</label>
                        <RadixSelect
                          value={invoiceType}
                          onValueChange={(v) => setInvoiceType(v as any)}
                          ariaLabel="Tipo de Comprobante"
                          options={[
                            { value: 'consumo', label: 'Consumo (B02)' },
                            { value: 'credito', label: 'Crédito Fiscal (B01)' },
                            { value: 'ticket', label: 'Ticket Normal' },
                          ]}
                        />
                      </div>
                      <div>
                        <label className="pos-form-label">Secuencia NCF</label>
                        <div
                          className="pos-input pos-num"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            fontWeight: 700,
                            color: nextNcfPreview ? 'var(--pos-accent-text)' : 'var(--text-muted)',
                            background: 'var(--pos-strip-bg)',
                          }}
                        >
                          {nextNcfPreview || 'Sin NCF'}
                        </div>
                      </div>
                      <div>
                        <label className="pos-form-label">
                          <Calendar size={11} /> Fecha
                        </label>
                        <input type="date" value={saleDate} onChange={e => setSaleDate(e.target.value)} className="pos-input pos-num" />
                      </div>
                      <div>
                        <label className="pos-form-label">
                          <FileText size={11} /> Documento / Orden #
                        </label>
                        <input type="text" placeholder="Ej. Orden de compra #" value={voucherDocument} onChange={e => setVoucherDocument(e.target.value)} className="pos-input" />
                      </div>
                    </div>
                  )}
                </div>

                {/* Franja de Crédito al ras (solo Abono inicial + Saldo a crédito) */}
                {isCreditSaleMode && (
                  <div
                    data-ignore-pos-enter="true"
                    style={{
                      padding: '9px 18px 11px',
                      borderTop: '1px solid var(--pos-credit-border)',
                      background: 'var(--pos-credit-bg)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '16px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <label className="pos-form-label" style={{ marginBottom: 0, whiteSpace: 'nowrap' }}>
                        Abono inicial ({currency})
                      </label>
                      <input
                        type="text"
                        placeholder="0.00"
                        value={creditDownPayment}
                        onChange={e => {
                          const val = e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.');
                          setCreditDownPayment(val);
                        }}
                        className="pos-input pos-num"
                        style={{ width: '140px', fontWeight: 700 }}
                      />
                    </div>

                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginLeft: 'auto' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Saldo a crédito</span>
                      <span className="pos-num" style={{ fontSize: '1.12rem', fontWeight: 800, color: 'var(--pos-credit-text)', lineHeight: 1.2 }}>
                        {currency}{creditBalancePreview.toFixed(2)}
                      </span>
                    </div>
                  </div>
                )}

                {/* Mecánico en línea */}
                {hasFeature('mechanics') && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '7px 18px', borderTop: '1px solid var(--border-light)', background: 'var(--pos-surface)' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-secondary)', marginRight: '2px' }}>Mecánico:</span>
                    <button
                      type="button"
                      onClick={() => setSelectedMechanic('')}
                      className="pos-tool-btn"
                      style={{
                        height: '25px',
                        padding: '0 9px',
                        fontSize: '0.73rem',
                        borderColor: selectedMechanic === '' ? 'var(--accent-primary)' : 'var(--border-medium)',
                        background: selectedMechanic === '' ? 'var(--accent-primary-light)' : 'transparent',
                        color: selectedMechanic === '' ? 'var(--pos-accent-text)' : 'var(--text-secondary)',
                      }}
                    >
                      <X size={11} /> Ninguno
                    </button>
                    {mechanics.map(m => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setSelectedMechanic(m.id)}
                        className="pos-tool-btn"
                        style={{
                          height: '25px',
                          padding: '0 9px',
                          fontSize: '0.73rem',
                          borderColor: selectedMechanic === m.id ? 'var(--accent-primary)' : 'var(--border-medium)',
                          background: selectedMechanic === m.id ? 'var(--accent-primary-light)' : 'transparent',
                          color: selectedMechanic === m.id ? 'var(--pos-accent-text)' : 'var(--text-primary)',
                        }}
                      >
                        <Wrench size={11} /> {m.name}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Barra de búsqueda compacta + entrada rápida (unida directamente arriba de la tabla de productos) */}
          <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--border-medium)', flexShrink: 0, position: 'relative', zIndex: 70, background: 'var(--pos-surface)' }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', flex: '1 1 240px', minWidth: '200px' }}>
                <Search size={15} style={{ position: 'absolute', left: '11px', top: '50%', transform: 'translateY(-50%)', color: 'var(--pos-accent-text)' }} />
                <input
                  ref={searchInputRef}
                  data-guide="pos-search"
                  autoFocus
                  type="text"
                  placeholder={repairsEnabled ? 'Código, producto o reparación (RP-...)...' : 'Buscar por código o nombre del producto...'}
                  value={searchTerm}
                  onChange={(e) => {
                    setSearchTerm(e.target.value);
                    if (pendingItem) setPendingItem(null);
                  }}
                  className="pos-input"
                  style={{
                    height: '36px',
                    padding: (searchTerm.trim() !== '' || pendingItem) ? '0 64px 0 34px' : '0 12px 0 34px',
                    border: '1.5px solid var(--accent-primary)',
                    fontSize: '0.86rem',
                  }}
                />
                {(searchTerm.trim() !== '' || pendingItem) && (
                  <button
                    type="button"
                    onClick={cancelPendingSelection}
                    title="Limpiar (ESC)"
                    style={{
                      position: 'absolute',
                      right: '6px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'var(--pos-strip-bg)',
                      border: '1px solid var(--border-medium)',
                      borderRadius: '4px',
                      padding: '2px 6px',
                      cursor: 'pointer',
                      color: 'var(--text-secondary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      fontSize: '0.68rem',
                      fontWeight: 700,
                    }}
                  >
                    <X size={11} /> ESC
                  </button>
                )}

                {/* Menú Flotante de Resultados de Búsqueda */}
                {(searchTerm.trim() !== '' && !pendingItem) && (
                  <div style={{
                    position: 'absolute', top: 'calc(100% + 4px)', left: 0, width: 'max(100%, 420px)', maxWidth: '80vw',
                    background: 'var(--pos-surface)', border: '1px solid var(--border-medium)',
                    borderRadius: '8px', boxShadow: 'var(--shadow-lg)',
                    maxHeight: '290px', overflowY: 'auto', zIndex: 100
                  }}>
                    {searchIsRepairCode ? (() => {
                      const matchedRepair = findRepairByCode(effectiveCompanyId, searchTerm);
                      const bal = matchedRepair ? getRepairBalance(matchedRepair) : 0;
                      return (
                        <div
                          onClick={() => {
                            addRepairToCart(matchedRepair);
                            setSearchTerm('');
                            setPendingItem(null);
                          }}
                          style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', cursor: 'pointer', background: 'var(--pos-surface)' }}
                          onMouseEnter={e => e.currentTarget.style.background = 'var(--pos-row-hover)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'var(--pos-surface)'}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                            <Wrench size={15} color="var(--pos-accent-text)" />
                            {matchedRepair ? (
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 700, fontSize: '0.86rem', color: 'var(--text-primary)' }}>
                                  #{String(matchedRepair.orderNumber).padStart(4, '0')} — {matchedRepair.brand} {matchedRepair.model}
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                                  {matchedRepair.customerName} (clic o <b style={{ color: 'var(--text-primary)' }}>Enter</b> para cobrar)
                                </div>
                              </div>
                            ) : (
                              <span style={{ color: 'var(--text-secondary)', fontSize: '0.84rem' }}>
                                Orden de reparación detectada — presiona <b style={{ color: 'var(--text-primary)' }}>Enter</b>
                              </span>
                            )}
                          </div>
                          {matchedRepair && (
                            <div className="pos-num" style={{ fontWeight: 800, color: matchedRepair.paid ? 'var(--accent-success)' : 'var(--pos-accent-text)', whiteSpace: 'nowrap' }}>
                              {matchedRepair.paid ? 'Pagada' : `${currency}${bal.toFixed(2)}`}
                            </div>
                          )}
                        </div>
                      );
                    })() : filteredProducts.length === 0 ? (
                      <div style={{ padding: '14px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.84rem' }}>No se encontraron productos</div>
                    ) : (
                      filteredProducts.map(product => {
                        const extraInfo = [
                          product.vehicleCompatibility || '',
                          product.size ? `Talla ${product.size}` : '',
                          product.color || '',
                          product.imeiSerial ? `IMEI ${product.imeiSerial}` : '',
                          product.expirationDate ? `Vence ${String(product.expirationDate).slice(0, 10)}` : '',
                        ].filter(Boolean);
                        const unitTag = product.unitOfMeasure && product.unitOfMeasure !== 'Unidad' ? ` ${product.unitOfMeasure}` : '';
                        return (
                        <div
                          key={product.id}
                          onClick={() => selectProductForEntry(product)}
                          style={{ padding: '9px 14px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', background: 'var(--pos-surface)' }}
                          onMouseEnter={e => e.currentTarget.style.background = 'var(--pos-row-hover)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'var(--pos-surface)'}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: '0.86rem', color: 'var(--text-primary)' }}>{product.name}</div>
                            <div className="pos-num" style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                              {getLocationLabel(product)} — Stock: <strong style={{ color: (product.stock || 0) <= 5 ? 'var(--accent-warning)' : 'var(--text-secondary)' }}>{product.stock || 0}{unitTag}</strong>
                              {extraInfo.length > 0 && ` — ${extraInfo.join(' / ')}`}
                            </div>
                          </div>
                          <div style={{ textAlign: 'right', flexShrink: 0, marginLeft: '12px' }}>
                            <div className="pos-num" style={{ fontWeight: 800, color: 'var(--pos-accent-text)', fontSize: '0.88rem' }}>
                              {currency}{getPrice(product, priceLevel).toFixed(2)}
                            </div>
                            {getCustomPrice(product) !== null && <CustomPriceBadge />}
                          </div>
                        </div>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* Campos de entrada rápida compactos */}
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', opacity: pendingItem ? 1 : 0.68, pointerEvents: pendingItem ? 'auto' : 'none', transition: 'opacity 150ms ease' }}>
                <div style={{ display: 'flex', alignItems: 'center', height: '36px', border: '1px solid var(--border-medium)', borderRadius: '6px', background: 'var(--pos-input-bg)', overflow: 'hidden' }}>
                  <span style={{ padding: '0 7px', fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-muted)', borderRight: '1px solid var(--border-light)' }}>
                    {pendingItem?.unitOfMeasure && pendingItem.unitOfMeasure !== 'Unidad' ? pendingItem.unitOfMeasure : 'Cant'}
                  </span>
                  <input
                    type="number"
                    min={isFractionalUnit(pendingItem?.unitOfMeasure) || hasFeature('fractionalUnits') ? '0.01' : '1'}
                    step={isFractionalUnit(pendingItem?.unitOfMeasure) || hasFeature('fractionalUnits') ? '0.25' : '1'}
                    title="Cantidad"
                    aria-label="Cantidad"
                    value={pendingQuantity}
                    onChange={e => {
                      const allowDec = isFractionalUnit(pendingItem?.unitOfMeasure) || hasFeature('fractionalUnits');
                      const parsed = allowDec ? parseFloat(e.target.value) : parseInt(e.target.value, 10);
                      setPendingQuantity(Number.isFinite(parsed) && parsed > 0 ? parsed : 1);
                    }}
                    className="pos-num"
                    style={{ width: '54px', height: '100%', padding: '0 6px', border: 'none', background: 'transparent', color: 'var(--text-primary)', textAlign: 'center', fontWeight: 700, fontSize: '0.84rem', outline: 'none' }}
                  />
                </div>

                {(() => {
                  const hasCustomPrice = pendingItem !== null && getCustomPrice(pendingItem) === pendingPrice;
                  return (
                    <div style={{ display: 'flex', alignItems: 'center', height: '36px', border: `1px solid ${hasCustomPrice ? 'var(--accent-success)' : 'var(--border-medium)'}`, borderRadius: '6px', background: 'var(--pos-input-bg)', overflow: 'hidden' }}>
                      <span style={{ padding: '0 7px', fontSize: '0.74rem', fontWeight: 700, color: 'var(--text-muted)', borderRight: '1px solid var(--border-light)' }}>{currency}</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        title={hasCustomPrice ? 'Precio Único del cliente' : 'Precio Unitario'}
                        aria-label="Precio unitario"
                        value={pendingPrice}
                        onChange={e => setPendingPrice(parseFloat(e.target.value) || 0)}
                        className="pos-num"
                        style={{ width: '76px', height: '100%', padding: '0 8px', border: 'none', background: 'transparent', color: 'var(--text-primary)', textAlign: 'right', fontWeight: 700, fontSize: '0.84rem', outline: 'none' }}
                      />
                    </div>
                  );
                })()}

                <div style={{ minWidth: '82px', textAlign: 'right' }} title={`ITBIS: ${currency}${(pendingPrice * pendingQuantity * taxRateVal).toFixed(2)}`}>
                  <div className="pos-num" style={{ fontSize: '0.96rem', fontWeight: 800, color: 'var(--pos-accent-text)', whiteSpace: 'nowrap' }}>
                    {currency}{(pendingPrice * pendingQuantity).toFixed(2)}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={addPendingToCart}
                  className="btn btn-primary"
                  style={{ height: '36px', padding: '0 14px', fontSize: '0.83rem', fontWeight: 700, borderRadius: '6px' }}
                >
                  <Plus size={15} /> Agregar
                </button>
              </div>
            </div>
          </div>

          {/* Productos en la venta (flex: 1, tabla limpia con scroll interno) */}
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '7px 18px', borderBottom: '1px solid var(--border-light)', flexShrink: 0, background: 'var(--pos-strip-bg)' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span>Productos en la venta</span>
                {cart.length > 0 && (
                  <span className="pos-num" style={{ fontSize: '0.73rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
                    {cartItemCount} {cartItemCount === 1 ? 'artículo' : 'artículos'}
                  </span>
                )}
              </div>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={clearCart}
                  className="pos-tool-btn"
                  style={{ height: '25px', padding: '0 9px', fontSize: '0.73rem', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)' }}
                >
                  <Trash2 size={12} /> Vaciar
                </button>
              )}
            </div>

            <div className="pos-cart-scroll">
              <table className="pos-table">
                <thead>
                  <tr>
                    <th style={{ width: '40px', paddingLeft: '18px' }}>#</th>
                    <th>Producto</th>
                    <th style={{ textAlign: 'center', width: '118px' }}>Cantidad</th>
                    <th style={{ textAlign: 'right', width: '116px' }}>Precio Unit.</th>
                    <th style={{ textAlign: 'right', width: '120px' }}>Total</th>
                    <th style={{ textAlign: 'center', width: '48px', paddingRight: '14px' }}></th>
                  </tr>
                </thead>
                {cart.length > 0 && (
                  <tbody>
                    {cart.map((item, index) => {
                      const itemTotal = (item.price * item.quantity) * (1 - (item.discount || 0) / 100);
                      return (
                        <tr key={item.id}>
                          <td className="pos-num" style={{ padding: '8px 12px 8px 18px', fontWeight: 600, color: 'var(--text-muted)', fontSize: '0.78rem' }}>{index + 1}</td>
                          <td style={{ padding: '8px 12px', fontSize: '0.84rem' }}>
                            <div style={{ fontWeight: 600, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              {item.isRepair && <Wrench size={13} color="var(--pos-accent-text)" />}
                              <span>{item.name}</span>
                              {item.isCustomPrice && <CustomPriceBadge />}
                              {item.discount > 0 && (
                                <span className="pos-num" style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--accent-success)' }}>
                                  (-{item.discount}%)
                                </span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '1px' }}>
                              {item.isRepair ? `Servicio técnico ${item.code ? `(${item.code})` : ''}` : getLocationLabel(item)}
                              {item.note ? ` — ${item.note}` : ''}
                            </div>
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'center' }}>
                            <div className="pos-qty-stepper" style={{ opacity: item.isRepair ? 0.6 : 1 }}>
                              <button type="button" onClick={() => updateQuantity(item.id, -1)} disabled={!!item.isRepair} aria-label="Reducir cantidad"><Minus size={11} /></button>
                              <span style={{ padding: '0 4px' }}>
                                {item.quantity}{item.unitOfMeasure && item.unitOfMeasure !== 'Unidad' ? ` ${item.unitOfMeasure}` : ''}
                              </span>
                              <button type="button" onClick={() => updateQuantity(item.id, 1)} disabled={!!item.isRepair} aria-label="Aumentar cantidad"><Plus size={11} /></button>
                            </div>
                          </td>
                          <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                            {currency}{item.price.toFixed(2)}
                            {item.isCustomPrice && item.regularPrice !== item.price && (
                              <div className="pos-num" style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textDecoration: 'line-through' }}>{currency}{item.regularPrice.toFixed(2)}</div>
                            )}
                          </td>
                          <td className="pos-num" style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 700, color: 'var(--pos-accent-text)', fontSize: '0.88rem' }}>{currency}{itemTotal.toFixed(2)}</td>
                          <td style={{ padding: '8px 14px 8px 8px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleRemove(item.id)}
                              style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--accent-danger)', padding: '4px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: '4px' }}
                              title="Eliminar"
                              aria-label={`Eliminar ${item.name}`}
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
              {cart.length === 0 && (
                <div className="pos-cart-empty">
                  <ShoppingCart size={28} style={{ opacity: 0.28, marginBottom: '8px' }} />
                  <p style={{ margin: '0 0 4px 0', fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-secondary)' }}>No hay productos en la venta</p>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-muted)' }}>Usa el buscador o presiona F2 para escanear un artículo.</p>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ===================== COLUMNA DERECHA: RESUMEN DE VENTAS (UNIDO POR LÍNEA DE 1PX) ===================== */}
        <aside className="pos-right-col pos-checkout-bar">
          {/* Cabecera del Resumen */}
          <div style={{ padding: '10px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
            <h2 style={{ fontSize: '0.9rem', fontWeight: 800, margin: 0, color: 'var(--text-primary)', letterSpacing: '-0.01em' }}>Resumen de ventas</h2>
            <span className="pos-num" style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              {cartItemCount} {cartItemCount === 1 ? 'artículo' : 'artículos'}
            </span>
          </div>

          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
            {/* Referencia rápida de cliente, tarifa y condición */}
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.81rem' }}>
              <div className="flex-between" style={{ gap: '8px' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Cliente</span>
                <strong style={{ color: isCreditSaleMode && !clientName.trim() ? 'var(--pos-credit-text)' : 'var(--text-primary)', maxWidth: '185px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'right' }}>
                  {clientName.trim() || (isCreditSaleMode ? 'Sin seleccionar' : 'Público General')}
                </strong>
              </div>
              {clientRnc && (
                <div className="flex-between" style={{ gap: '8px' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>RNC / Cédula</span>
                  <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{clientRnc}</span>
                </div>
              )}
              {clientPhone.trim() && (
                <div className="flex-between" style={{ gap: '8px' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Teléfono</span>
                  <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{clientPhone}</span>
                </div>
              )}
              <div className="flex-between" style={{ gap: '8px' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Tarifa</span>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                  {priceLevel === 'frequent' ? 'Frecuente' : priceLevel === 'wholesale' ? 'Mayorista' : 'Público General'}
                </span>
              </div>
              <div className="flex-between" style={{ gap: '8px' }}>
                <span style={{ color: 'var(--text-secondary)' }}>Condición</span>
                <strong style={{ color: isCreditSaleMode ? 'var(--pos-credit-text)' : 'var(--text-primary)' }}>
                  {isCreditSaleMode ? 'Venta a Crédito' : 'Contado'}
                </strong>
              </div>
              {isVoucherMode && (
                <div className="flex-between" style={{ gap: '8px' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Comprobante</span>
                  <strong className="pos-num" style={{ color: 'var(--pos-accent-text)' }}>
                    {invoiceType === 'credito' ? 'Crédito Fiscal' : invoiceType === 'consumo' ? 'Consumo' : 'Ticket'}
                    {nextNcfPreview ? ` (${nextNcfPreview})` : ''}
                  </strong>
                </div>
              )}
              {hasFeature('mechanics') && selectedMechanic && (
                <div className="flex-between" style={{ gap: '8px' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>Mecánico</span>
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{mechanics.find(m => m.id === selectedMechanic)?.name || '—'}</span>
                </div>
              )}
            </div>

            {/* Desglose financiero */}
            <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border-light)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div className="flex-between" style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                <span>Subtotal</span>
                <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currency}{subtotal.toFixed(2)}</span>
              </div>
              <div className="flex-between" style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                <span>ITBIS{taxEnabled ? ` (${Math.round(taxRateVal * 100)}%)` : ''}</span>
                <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currency}{tax.toFixed(2)}</span>
              </div>
              {deliveryFeeVal > 0 && (
                <div className="flex-between" style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                  <span>Envío / Delivery</span>
                  <span className="pos-num" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currency}{deliveryFeeVal.toFixed(2)}</span>
                </div>
              )}
              <div className="flex-between" style={{ paddingTop: '10px', borderTop: '1px solid var(--border-medium)', alignItems: 'baseline' }}>
                <span style={{ fontSize: '0.98rem', fontWeight: 700, color: 'var(--text-primary)' }}>Total</span>
                <span className="pos-num" style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--pos-accent-text)', lineHeight: 1.05, letterSpacing: '-0.025em' }}>
                  {currency}{total.toFixed(2)}
                </span>
              </div>
              {isCreditSaleMode && (
                <div style={{ paddingTop: '8px', borderTop: '1px solid var(--pos-credit-border)', display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '0.84rem' }}>
                  {parsedCreditDownPayment > 0 && (
                    <div className="flex-between">
                      <span style={{ color: 'var(--text-secondary)' }}>Abono inicial</span>
                      <strong className="pos-num" style={{ color: 'var(--accent-success)' }}>{currency}{Math.min(total, parsedCreditDownPayment).toFixed(2)}</strong>
                    </div>
                  )}
                  <div className="flex-between">
                    <span style={{ fontWeight: 700, color: 'var(--pos-credit-text)' }}>Saldo pendiente</span>
                    <strong className="pos-num" style={{ color: 'var(--pos-credit-text)', fontSize: '1.05rem' }}>{currency}{creditBalancePreview.toFixed(2)}</strong>
                  </div>
                </div>
              )}
            </div>

            {/* Método de pago (o método del abono si es crédito con abono inicial) */}
            <div style={{ padding: '12px 18px', borderBottom: '1px solid var(--border-light)' }}>
              {isCreditSaleMode && parsedCreditDownPayment <= 0 ? (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                  <span>Cobro inicial</span>
                  <strong style={{ color: 'var(--pos-credit-text)' }}>Sin abono (100% a crédito)</strong>
                </div>
              ) : (
                <>
                  <div style={{ fontSize: '0.73rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '7px' }}>
                    {isCreditSaleMode ? 'Método del abono' : 'Método de pago'}
                  </div>
                  <div className="pos-segment" style={{ gridTemplateColumns: '0.92fr 0.82fr 1.26fr', height: '35px' }}>
                    {(['Efectivo', 'Tarjeta', 'Transferencia'] as const).map((method) => {
                      const isActive = paymentMethod === method;
                      return (
                        <button
                          key={method}
                          type="button"
                          onClick={() => setPaymentMethod(method)}
                          className={`pos-segment-btn${isActive ? ' is-active' : ''}`}
                          style={{ fontSize: '0.77rem' }}
                        >
                          {method}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Botón único de Cobro */}
          <div style={{ padding: '14px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--pos-surface)', flexShrink: 0 }}>
            <button
              type="button"
              data-guide="pos-checkout-btn"
              data-checkout-btn="true"
              className="pos-checkout-btn"
              onClick={handleCheckoutTrigger}
              disabled={cart.length === 0}
            >
              Cobrar (Enter)
            </button>
          </div>
        </aside>
      </div>

      {/* --- MODALS (PLANOS, SEPARADOS SOLO POR LÍNEAS FINAS) --- */}
      {modifierItem && createPortal(
        <div className="checkout-modal-overlay" onClick={() => setModifierItem(null)} style={{ zIndex: 9999, padding: '12px' }}>
          <div className="checkout-modal pos-modal-flat" onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: '340px', textAlign: 'left' }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <h3 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>Modificar artículo</h3>
              <button type="button" onClick={() => setModifierItem(null)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex', padding: '2px' }} aria-label="Cerrar"><X size={18} /></button>
            </div>
            <form onSubmit={applyModifier}>
              <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>{modifierItem.name}</div>
                <div>
                  <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Descuento (%)</label>
                  <input type="number" min="0" max="100" value={modifierItem.discount} onChange={e => setModifierItem({...modifierItem, discount: parseInt(e.target.value) || 0})} className="pos-num" style={{ width: '100%', height: '34px', padding: '0 10px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--pos-input-bg)', color: 'var(--text-primary)', fontSize: '0.85rem', outline: 'none' }} />
                </div>
                <div>
                  <label style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Nota (Opcional)</label>
                  <input type="text" placeholder="Ej. Sin empaque" value={modifierItem.note} onChange={e => setModifierItem({...modifierItem, note: e.target.value})} style={{ width: '100%', height: '34px', padding: '0 10px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--pos-input-bg)', color: 'var(--text-primary)', fontSize: '0.85rem', outline: 'none' }} />
                </div>
              </div>
              <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border-light)', display: 'flex', gap: '8px' }}>
                <button type="button" className="btn btn-outline" onClick={() => setModifierItem(null)} style={{ flex: 1 }}>Cancelar</button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>Aplicar</button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {isPaymentModalOpen && createPortal(
        <div className="checkout-modal-overlay" onClick={() => setIsPaymentModalOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 9999, padding: '12px' }}>
          <div className="checkout-modal pos-modal-flat" onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: '420px', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}>
            {/* Header */}
            <div style={{ padding: '13px 18px', borderBottom: '1px solid var(--border-medium)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, background: 'var(--pos-strip-bg)' }}>
              <h2 style={{ fontSize: '1rem', fontWeight: 800, margin: 0, color: 'var(--text-primary)' }}>Completar Pago</h2>
              <button type="button" onClick={() => setIsPaymentModalOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex', padding: '2px' }} aria-label="Cerrar"><X size={18} /></button>
            </div>

            {/* Body unificado con líneas de separación */}
            <div style={{ display: 'flex', flexDirection: 'column', overflowY: 'auto', flex: 1 }}>
              {/* Total */}
              <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px' }}>
                <div>
                  <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Total a pagar</div>
                  {cart.some(item => item.isCustomPrice) && (
                    <div style={{ fontSize: '0.73rem', fontWeight: 600, color: 'var(--accent-success)', marginTop: '2px' }}>
                      {cart.filter(item => item.isCustomPrice).length} precio(s) único(s) para {clientName}
                    </div>
                  )}
                </div>
                <div className="pos-num" style={{ fontSize: '1.95rem', fontWeight: 800, color: 'var(--pos-accent-text)', lineHeight: 1.05, letterSpacing: '-0.025em' }}>
                  {currency}{total.toFixed(2)}
                </div>
              </div>

              {/* Método de pago */}
              <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border-light)' }}>
                <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '8px' }}>Método de pago</label>
                <div className="pos-modal-seg">
                  {(['Efectivo', 'Tarjeta', 'Transferencia'] as const).map((method) => {
                    const isActive = paymentMethod === method;
                    return (
                      <button
                        key={method}
                        type="button"
                        onClick={() => { setPaymentMethod(method); setAmountReceived(''); }}
                        className={isActive ? 'is-active' : ''}
                      >
                        {method}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Detalle según método */}
              {paymentMethod === 'Efectivo' ? (
                <div style={{ padding: '14px 18px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <label style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Monto recibido</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="text"
                      autoFocus
                      placeholder="0.00"
                      value={amountReceived}
                      onChange={e => {
                        const val = e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.');
                        setAmountReceived(val);
                      }}
                      className="pos-num"
                      style={{ flex: 1, height: '44px', padding: '0 12px', fontSize: '1.28rem', fontWeight: 700, borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--pos-input-bg)', color: 'var(--text-primary)', outline: 'none' }}
                    />
                    <button type="button" className="btn btn-outline" onClick={() => setAmountReceived(total.toFixed(2))} style={{ height: '44px', padding: '0 14px', fontWeight: 700, fontSize: '0.86rem' }}>Exacto</button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '6px' }}>
                    {[20, 50, 100, 500].map(amt => (
                      <button key={amt} type="button" onClick={() => setAmountReceived(amt.toString())} className="btn btn-outline pos-num" style={{ padding: '8px 4px', fontSize: '0.88rem', fontWeight: 700, color: 'var(--accent-success)' }}>
                        {currency}{amt}
                      </button>
                    ))}
                  </div>

                  {amountReceived !== '' && !isNaN(parseFloat(amountReceived)) && (
                    <div style={{ paddingTop: '10px', borderTop: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontWeight: 700, color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
                        {parseFloat(amountReceived) >= total ? 'Cambio a devolver' : 'Falta'}
                      </span>
                      <span className="pos-num" style={{ fontSize: '1.4rem', fontWeight: 800, color: parseFloat(amountReceived) >= total ? 'var(--accent-success)' : 'var(--accent-danger)' }}>
                        {currency}{Math.abs(parseFloat(amountReceived) - total).toFixed(2)}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ padding: '18px', display: 'flex', alignItems: 'center', gap: '12px', color: 'var(--text-secondary)' }}>
                  <CreditCard size={22} color="var(--pos-accent-text)" style={{ flexShrink: 0 }} />
                  <span style={{ fontSize: '0.88rem' }}>Confirmar cobro por {paymentMethod.toLowerCase()}.</span>
                </div>
              )}
            </div>

            {/* Footer */}
            <div style={{ padding: '13px 18px', borderTop: '1px solid var(--border-medium)', background: 'var(--pos-strip-bg)' }}>
              <button
                type="button"
                data-checkout-btn="true"
                className="btn btn-primary pos-num"
                onClick={confirmPaymentFromModal}
                style={{ width: '100%', height: '44px', fontSize: '0.96rem', fontWeight: 800 }}
              >
                Confirmar Pago ({currency}{total.toFixed(2)})
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {isCheckoutOpen && createPortal(
        <div className="checkout-modal-overlay" style={{ position: 'fixed', inset: 0, zIndex: 9999, padding: '12px' }}>
          <div className="checkout-modal pos-modal-flat" style={{ width: '100%', maxWidth: '380px', display: 'flex', flexDirection: 'column' }}>
            {checkoutStep === 'processing' ? (
              <div style={{ padding: '28px 20px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                <div className="loader" style={{ margin: '10px' }}><svg viewBox="0 0 80 80"><circle r="32" cy="40" cx="40" id="test"></circle></svg></div>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 700, margin: '8px 0 4px', color: 'var(--text-primary)' }}>Procesando pago...</h2>
                <p style={{ color: 'var(--text-secondary)', margin: 0, fontSize: '0.85rem' }}>Registrando operación</p>
              </div>
            ) : (
              <>
                <div style={{ padding: '20px 20px 14px', textAlign: 'center', borderBottom: '1px solid var(--border-light)' }}>
                  <svg className="success-checkmark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 52" style={{ margin: '0 auto 10px', width: '64px', height: '64px' }}>
                    <circle className="success-checkmark__circle" cx="26" cy="26" r="25" fill="none"/>
                    <path className="success-checkmark__check" fill="none" d="M14.1 27.2l7.1 7.2 16.7-16.8"/>
                  </svg>
                  <h2 style={{ fontSize: '1.28rem', fontWeight: 800, color: lastCompletedSale?.isCredit ? 'var(--pos-credit-text)' : 'var(--accent-success)', margin: 0 }}>
                    {lastCompletedSale?.isCredit ? 'Venta a Crédito Registrada' : 'Venta Completada'}
                  </h2>
                </div>

                {lastCompletedSale?.isCredit && (
                  <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border-light)', fontSize: '0.85rem', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div className="flex-between">
                      <span style={{ color: 'var(--text-secondary)' }}>Cliente</span>
                      <strong style={{ color: 'var(--text-primary)' }}>{lastCompletedSale.client}</strong>
                    </div>
                    <div className="flex-between">
                      <span style={{ color: 'var(--text-secondary)' }}>Abono inicial</span>
                      <strong className="pos-num" style={{ color: 'var(--accent-success)' }}>{currency}{(Number(lastCompletedSale.amountPaid) || 0).toFixed(2)}</strong>
                    </div>
                    <div className="flex-between">
                      <span style={{ color: 'var(--text-secondary)' }}>Saldo pendiente</span>
                      <strong className="pos-num" style={{ color: 'var(--pos-credit-text)', fontSize: '0.98rem' }}>{currency}{(Number(lastCompletedSale.balanceDue) || 0).toFixed(2)}</strong>
                    </div>
                    {lastCompletedSale.dueDate && (
                      <div className="flex-between">
                        <span style={{ color: 'var(--text-secondary)' }}>Vencimiento</span>
                        <strong className="pos-num" style={{ color: 'var(--text-primary)' }}>{lastCompletedSale.dueDate}</strong>
                      </div>
                    )}
                  </div>
                )}

                {quickCash && quickCash > total && (
                  <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-secondary)' }}>Cambio</span>
                    <span className="pos-num" style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--accent-success)' }}>
                      {currency}{(quickCash - total).toFixed(2)}
                    </span>
                  </div>
                )}

                <div style={{ padding: '14px 20px', display: 'flex', flexDirection: 'column', gap: '8px', background: 'var(--pos-strip-bg)' }}>
                  <button type="button" className="btn btn-outline" onClick={handlePrintTicket} style={{ width: '100%', height: '40px' }}>
                    <Printer size={16} /> Imprimir Recibo
                  </button>
                  <button type="button" className="btn btn-primary" onClick={finishSale} style={{ width: '100%', height: '42px', fontSize: '0.95rem', fontWeight: 800 }}>
                    Nueva Venta (Enter)
                  </button>
                </div>
              </>
            )}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default POSInterface;
