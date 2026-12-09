import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation } from 'react-router-dom';
import { Search, ShoppingCart, Trash2, Plus, Minus, CreditCard, Banknote, PauseCircle, PlayCircle, Printer, Tag, X, Calendar, MapPin, StickyNote, FileText, History, Users, Star, Briefcase, Wrench, Mic, MicOff, ChevronDown, ChevronUp } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useBusiness } from '../context/BusinessContext';
import { useVoiceAssistant } from '../context/VoiceAssistantContext';
import { searchByRnc } from '../utils/rncLookup';

import { logAuditEvent } from '../firebase/auditService';
import { subscribeToMechanics } from '../firebase/localMechanicsService';
import { subscribeToCustomers } from '../firebase/customersService';
import { adjustInventoryStock } from '../firebase/inventoryService';
import { addSale } from '../firebase/localSalesService';
import { isRepairBarcode, findRepairByCode, getRepairBalance, markRepairDelivered, getLocalRepairs, subscribeToRepairs } from '../firebase/repairsService';
import type { RepairOrder } from '../firebase/repairsService';
import { invoke } from '@tauri-apps/api/core';
import Toast from './Toast';
import { normalizeString, smartSearch, isBarcodeLikeQuery, findExactBarcodeMatch } from '../utils/searchEngine';
import { toDayKey } from '../utils/dateRanges';
import {
  addDaysToIsoDate,
  getSaleBalanceDue,
  getSalePaidAmount,
  isCreditSale,
  roundMoney,
  type PaymentChannel,
} from '../utils/creditHelpers';

const MAX_CUSTOMER_SUGGESTIONS = 6;

const CustomPriceBadge = () => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '1px 6px', borderRadius: '10px', background: 'rgba(16, 185, 129, 0.12)', color: 'var(--accent-success)', fontSize: '0.7rem', fontWeight: 700, whiteSpace: 'nowrap' }}>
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

  const [posAlert, setPosAlert] = useState<{ message: string, type: 'error' | 'warning' } | null>(null);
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
  const [paymentMethod, setPaymentMethod] = useState<'Efectivo' | 'Tarjeta' | 'Transferencia' | 'Crédito'>('Efectivo');
  const [amountReceived, setAmountReceived] = useState<string>('');
  const [quickCash, setQuickCash] = useState<number | null>(null);
  const [creditDownPayment, setCreditDownPayment] = useState<string>('');
  const [creditDownPaymentMethod, setCreditDownPaymentMethod] = useState<PaymentChannel>('Efectivo');
  const [creditTermDays, setCreditTermDays] = useState<number>(15);
  const [creditDueDate, setCreditDueDate] = useState<string>(() => addDaysToIsoDate(toDayKey(new Date()), 15));
  const [lastCompletedSale, setLastCompletedSale] = useState<any | null>(null);
  
  // Estado para la entrada manual del producto seleccionado
  const [pendingItem, setPendingItem] = useState<any | null>(null);
  const [pendingQuantity, setPendingQuantity] = useState<number>(1);
  const [pendingPrice, setPendingPrice] = useState<number>(0);
  
  
  const [localClientName, setLocalClientName] = useState('');
  const [localClientAddress, setLocalClientAddress] = useState('');
  const [localClientRnc, setLocalClientRnc] = useState('');
  const [localInvoiceType, setLocalInvoiceType] = useState<'ticket' | 'consumo' | 'credito'>('ticket');
  const [saleDate, setSaleDate] = useState(() => toDayKey(new Date()));
  const [localSaleNote, setLocalSaleNote] = useState('');
  const [voucherDocument, setVoucherDocument] = useState('');
  const [showMoreData, setShowMoreData] = useState(isVoucherMode);

  useEffect(() => {
    if (isVoucherMode) setShowMoreData(true);
  }, [isVoucherMode]);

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

  const customerSuggestions = useMemo(() => {
    const term = normalizeString(clientName);
    if (!term) return [];
    return customers
      .filter(c => normalizeString(c.name || '').includes(term) || normalizeString(c.documentId || '').includes(term))
      .slice(0, MAX_CUSTOMER_SUGGESTIONS);
  }, [customers, clientName]);

  const selectCustomer = (customer: any) => {
    setSelectedCustomerId(customer.id);
    setClientName(customer.name);
    setClientRnc(customer.documentId || '');
    setClientAddress(customer.address || '');
    setShowCustomerList(false);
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

  // Motor de búsqueda inteligente ultra-rápido y tolerante a fallos
  const filteredProducts = useMemo(() => {
    if (searchTerm.trim() === '') return [];
    const items = selectedCategory === 'Todos' ? inventory : inventory.filter(p => p.category === selectedCategory);
    return smartSearch(items, searchTerm, ['name', 'code', 'referenceCode', 'category']);
  }, [inventory, selectedCategory, searchTerm]);

  const subtotal = cart.reduce((acc, item) => acc + ((item.price * item.quantity) * (1 - (item.discount || 0)/100)), 0);
  const tax = subtotal * taxRateVal;
  const total = parseFloat((subtotal + tax).toFixed(2));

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
          // El método elegido en el panel de Resumen se respeta.
          openPaymentModal();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cart, pendingItem, pendingQuantity, pendingPrice, isCheckoutOpen, isPaymentModalOpen, modifierItem, showCustomerList, checkoutStep, paymentMethod, amountReceived, creditDownPayment, creditDownPaymentMethod, creditDueDate, creditTermDays, total, filteredProducts, searchTerm, repairsEnabled, clientName, saleNote, effectiveCompanyId]);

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

  const addToCart = (product: any) => {
    if (product.stock <= 5) {
      setPosAlert({ message: `¡Aviso! Quedan pocas unidades de ${product.name} (Stock: ${product.stock})`, type: 'warning' });
    }
    setCart(prev => {
      const exists = prev.find(item => item.id === product.id);
      if (exists) return prev.map(item => item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item);
      return [...prev, { ...product, price: getPrice(product, priceLevel), regularPrice: getLevelPrice(product, priceLevel), isCustomPrice: getCustomPrice(product) !== null, quantity: 1, discount: 0, note: '' }];
    });
  };

  const selectProductForEntry = (product: any) => {
    setPendingItem(product);
    setSearchTerm(product.name);
    setPendingQuantity(1);
    setPendingPrice(getPrice(product, priceLevel));
  };

  const addPendingToCart = () => {
    if (!pendingItem) return;
    
    if (pendingItem.stock <= 5) {
      setPosAlert({ message: `¡Aviso! Quedan pocas unidades de ${pendingItem.name} (Stock: ${pendingItem.stock})`, type: 'warning' });
    }
    
    // Si el cajero cambia el precio a mano, deja de ser el precio único del cliente.
    const isCustomPrice = getCustomPrice(pendingItem) === pendingPrice;
    const regularPrice = getLevelPrice(pendingItem, priceLevel);

    setCart(prev => {
      const exists = prev.find(item => item.id === pendingItem.id);
      if (exists) {
        return prev.map(item => item.id === pendingItem.id ? { ...item, quantity: item.quantity + pendingQuantity, price: pendingPrice, regularPrice, isCustomPrice } : item);
      }
      return [...prev, { ...pendingItem, price: pendingPrice, regularPrice, isCustomPrice, quantity: pendingQuantity, discount: 0, note: '' }];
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
    // Las órdenes de reparación son una sola unidad.
    setCart(cart.map(item => item.id === id && !item.isRepair ? { ...item, quantity: Math.max(1, item.quantity + delta) } : item));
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
    if (paymentMethod === 'Crédito') {
      if (!clientName.trim()) {
        setPosAlert({
          message: 'Para vender a Crédito debes indicar o seleccionar un cliente.',
          type: 'error',
        });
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
      setIsPaymentModalOpen(false);
      processPayment(parsedDown, 'Crédito', {
        downPayment: Math.min(parsedDown, total),
        downPaymentMethod: creditDownPaymentMethod,
        dueDate: creditDueDate || addDaysToIsoDate(toDayKey(new Date()), creditTermDays),
        termDays: creditTermDays,
      });
      return;
    }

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
    creditInfo?: { downPayment: number; downPaymentMethod: PaymentChannel; dueDate: string; termDays: number }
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
        dueDate: isCreditMethod ? (creditInfo?.dueDate || addDaysToIsoDate(saleDateStr, 15)) : null,
        creditTermDays: isCreditMethod ? (creditInfo?.termDays || 15) : null,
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
    setInvoiceType('ticket');
    setClientAddress('');
    setSaleNote('');
    setVoucherDocument('');
    setPaymentMethod('Efectivo');
    setCreditDownPayment('');
    setCreditDownPaymentMethod('Efectivo');
    setCreditTermDays(15);
    setCreditDueDate(addDaysToIsoDate(toDayKey(new Date()), 15));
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
      const itemTotal = ((item.price * item.quantity) * (1 - (item.discount || 0)/100)).toFixed(2);
      itemsHtml += `
        <tr>
          <td style="padding: 4px 0; font-size: 12px; vertical-align: top;">${item.quantity}</td>
          <td style="padding: 4px 5px; font-size: 12px;">${item.name}${item.discount ? ` <br><small>(-${item.discount}%)</small>` : ''}</td>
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
        ${lastSale.client || lastSale.clientRnc ? '<div class="line"></div>' : ''}
        ${lastSale.client ? `<div class="row"><span>Cliente:</span><span>${lastSale.client}</span></div>` : ''}
        ${lastSale.clientRnc ? `<div class="row"><span>RNC/Cédula:</span><span>${lastSale.clientRnc}</span></div>` : ''}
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

  const openPaymentModal = () => {
    // Respeta el método de pago elegido en el panel de Resumen.
    setAmountReceived('');
    setCreditDownPayment('');
    setCreditDownPaymentMethod('Efectivo');
    setCreditDueDate(addDaysToIsoDate(toDayKey(new Date()), creditTermDays));
    setIsPaymentModalOpen(true);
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

  const fieldLabelStyle: React.CSSProperties = { display: 'block', fontSize: '0.75rem', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '4px' };
  const fieldInputStyle: React.CSSProperties = { width: '100%', padding: '7px 10px', borderRadius: '6px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', outline: 'none', fontSize: '0.85rem' };
  const headerBtnStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 12px', fontSize: '0.82rem' };
  const cartItemCount = cart.reduce((acc, item) => acc + (Number(item.quantity) || 0), 0);
  const searchIsRepairCode = repairsEnabled && isRepairBarcode(searchTerm);

  return (
    <div className="pos-root" style={{ padding: '14px 18px', height: '100%', display: 'flex', flexDirection: 'column', position: 'relative', minHeight: 0 }}>
      <style>{`
        .pos-root .pos-layout { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 64fr) minmax(330px, 36fr); gap: 14px; }
        .pos-root .pos-left-col { display: flex; flex-direction: column; gap: 12px; min-height: 0; min-width: 0; }
        .pos-root .pos-right-col { display: flex; flex-direction: column; min-height: 0; min-width: 0; }
        .pos-root .pos-side-scroll { flex: 1; min-height: 0; overflow-y: auto; }
        .pos-root .pos-cart-scroll { flex: 1; min-height: 0; overflow-y: auto; }
        @media (max-width: 1199px) {
          .pos-root { height: auto !important; }
          .pos-root .pos-layout { grid-template-columns: minmax(0, 1fr); }
          .pos-root .pos-cart-scroll { max-height: 50vh; min-height: 160px; }
          .pos-root .pos-side-scroll { overflow: visible; }
          .pos-root .pos-checkout-bar { position: sticky; bottom: 0; z-index: 40; }
        }
      `}</style>

      {/* Toast Notification Area */}
      {posAlert && (
        <div style={{ position: 'absolute', top: '24px', left: '50%', transform: 'translateX(-50%)', zIndex: 10000 }}>
          <Toast message={posAlert.message} type={posAlert.type} onClose={() => setPosAlert(null)} />
        </div>
      )}

      {/* Layout principal: izquierda (búsqueda + carrito) / derecha (cliente + resumen) */}
      <div className="pos-layout">

        {/* ===================== COLUMNA IZQUIERDA ===================== */}
        <div className="pos-left-col">

          {/* Cabecera compacta */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', flexShrink: 0 }}>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ fontSize: '1.45rem', fontWeight: 800, lineHeight: 1.2 }}>{isVoucherMode ? 'Venta con Comprobante' : 'Punto de Venta'}</h1>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Caja #1 · Turno Matutino <span style={{ opacity: 0.6 }}>(F2: Buscar, ESC: Cancelar ítem, Enter: Cobrar{voiceCtx?.isEnabled ? ', F4: Voz IA' : ''})</span></p>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              {voiceCtx && voiceCtx.isEnabled && (
                <button
                  onClick={voiceCtx.toggleListening}
                  className={`btn ${voiceCtx.isListening ? 'btn-primary' : 'btn-outline'}`}
                  style={{
                    ...headerBtnStyle,
                    ...(voiceCtx.isListening
                      ? { background: 'var(--accent-danger)', borderColor: 'var(--accent-danger)', color: '#FFFFFF' }
                      : { borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)' }),
                  }}
                  title="Hablar por micrófono para vender, consultar inventario o pedir ayuda (F4)"
                >
                  {voiceCtx.isListening ? <MicOff size={16} /> : <Mic size={16} />}
                  {voiceCtx.isListening ? 'Escuchando...' : 'Voz IA (F4)'}
                </button>
              )}

              {/* Navegación entre Venta Normal y Comprobante (controlado en tiempo real por Premium NCF) */}
              {!isVoucherMode ? (
                hasPremium('voucherNCF') && (
                  <button className="btn btn-outline" onClick={(e) => {
                    if (cart.length > 0) {
                      e.preventDefault();
                      (window as any).showPosExitWarning && (window as any).showPosExitWarning('/voucher-pos');
                    } else {
                      navigate('/voucher-pos');
                    }
                  }} style={headerBtnStyle} title="Ir a Venta con Comprobante">
                    <FileText size={15} /> Comprobante
                  </button>
                )
              ) : (
                <button className="btn btn-outline" onClick={(e) => {
                  if (cart.length > 0) {
                    e.preventDefault();
                    (window as any).showPosExitWarning && (window as any).showPosExitWarning('/pos');
                  } else {
                    navigate('/pos');
                  }
                }} style={headerBtnStyle} title="Ir a Venta Normal">
                  <ShoppingCart size={15} /> Venta Normal
                </button>
              )}

              <button className="btn btn-outline" onClick={handleOpenDrawer} style={headerBtnStyle}>
                <Banknote size={16} /> Abrir Caja
              </button>

              <button className="btn btn-outline" onClick={(e) => {
                if (cart.length > 0) {
                  e.preventDefault();
                  (window as any).showPosExitWarning && (window as any).showPosExitWarning('/sales-history');
                } else {
                  navigate('/sales-history');
                }
              }} style={headerBtnStyle} title="Ir al Historial">
                <History size={16} /> Historial
              </button>

              {heldCarts.length > 0 && (
                <button className="btn btn-primary" onClick={handleResumeSale} style={{ ...headerBtnStyle, animation: 'pulse 2s infinite' }}>
                  <PlayCircle size={16} /> Retomar ({heldCarts.length})
                </button>
              )}

              <button className="btn btn-outline" onClick={handlePauseSale} disabled={cart.length === 0} style={headerBtnStyle}>
                <PauseCircle size={16} /> Pausar
              </button>
            </div>
          </div>

          {/* Entrada de Productos: búsqueda + cantidad + precio + total + agregar en una fila */}
          <div className="card" style={{ padding: '12px 14px', flexShrink: 0, position: 'relative', zIndex: 50 }}>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', flex: '1 1 220px', minWidth: '200px' }}>
                <Search size={18} style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', color: 'var(--accent-primary)' }} />
                <input
                  ref={searchInputRef}
                  data-guide="pos-search"
                  autoFocus
                  type="text"
                  placeholder={repairsEnabled ? 'Escanea o busca producto / orden de reparación (RP-...)' : 'Escanea o busca el código / nombre del producto...'}
                  value={searchTerm}
                  onChange={(e) => {
                    setSearchTerm(e.target.value);
                    if (pendingItem) setPendingItem(null);
                  }}
                  style={{
                    width: '100%', padding: '10px 38px 10px 42px', borderRadius: '8px',
                    border: '2px solid var(--accent-primary)', background: 'var(--bg-app)',
                    fontSize: '0.95rem', color: 'var(--text-primary)', outline: 'none'
                  }}
                />
                {(searchTerm.trim() !== '' || pendingItem) && (
                  <button
                    type="button"
                    onClick={cancelPendingSelection}
                    title="Limpiar y buscar otro artículo (ESC)"
                    style={{
                      position: 'absolute',
                      right: '8px',
                      top: '50%',
                      transform: 'translateY(-50%)',
                      background: 'var(--bg-card)',
                      border: '1px solid var(--border-medium)',
                      borderRadius: '6px',
                      padding: '3px 6px',
                      cursor: 'pointer',
                      color: 'var(--text-secondary)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      fontSize: '0.7rem',
                      fontWeight: 700,
                    }}
                  >
                    <X size={13} /> ESC
                  </button>
                )}

                {/* Menú Flotante de Resultados de Búsqueda */}
                {(searchTerm.trim() !== '' && !pendingItem) && (
                  <div style={{
                    position: 'absolute', top: 'calc(100% + 4px)', left: 0, width: 'max(100%, 420px)', maxWidth: '80vw',
                    background: 'var(--bg-card)', border: '1px solid var(--border-medium)',
                    borderRadius: '8px', boxShadow: 'var(--shadow-md)',
                    maxHeight: '300px', overflowY: 'auto', zIndex: 100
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
                          style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', cursor: 'pointer', background: 'var(--bg-card)' }}
                          onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-app)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'var(--bg-card)'}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                            <Wrench size={16} color="var(--accent-primary)" />
                            {matchedRepair ? (
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 700, fontSize: '0.88rem', color: 'var(--text-primary)' }}>
                                  #{String(matchedRepair.orderNumber).padStart(4, '0')} · {matchedRepair.brand} {matchedRepair.model}
                                </div>
                                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                                  {matchedRepair.customerName} · Clic o <b style={{ color: 'var(--text-primary)' }}>Enter</b> para cobrar
                                </div>
                              </div>
                            ) : (
                              <span style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                                Orden de reparación detectada — presiona <b style={{ color: 'var(--text-primary)' }}>Enter</b> para buscar y cobrar
                              </span>
                            )}
                          </div>
                          {matchedRepair && (
                            <div style={{ fontWeight: 800, color: matchedRepair.paid ? 'var(--accent-success)' : 'var(--accent-primary)', whiteSpace: 'nowrap' }}>
                              {matchedRepair.paid ? 'Pagada' : `${currency}${bal.toFixed(2)}`}
                            </div>
                          )}
                        </div>
                      );
                    })() : filteredProducts.length === 0 ? (
                      <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)' }}>No se encontraron productos</div>
                    ) : (
                      filteredProducts.map(product => (
                        <div
                          key={product.id}
                          onClick={() => selectProductForEntry(product)}
                          style={{ padding: '10px 14px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', cursor: 'pointer', background: 'var(--bg-card)' }}
                          onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-app)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'var(--bg-card)'}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700 }}>{product.name}</div>
                            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{getLocationLabel(product)} | Stock: {product.stock || 0}</div>
                          </div>
                          <div style={{ textAlign: 'right', flexShrink: 0, marginLeft: '12px' }}>
                            <div style={{ fontWeight: 800, color: 'var(--accent-primary)' }}>
                              {currency}{getPrice(product, priceLevel).toFixed(2)}
                            </div>
                            {getCustomPrice(product) !== null && <CustomPriceBadge />}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Campos de entrada rápida (activos al seleccionar un producto) */}
              <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-end', opacity: pendingItem ? 1 : 0.45, pointerEvents: pendingItem ? 'auto' : 'none', transition: 'opacity 0.2s' }}>
                <div style={{ width: '72px' }}>
                  <label style={fieldLabelStyle}>Cantidad</label>
                  <input
                    type="number"
                    min="1"
                    value={pendingQuantity}
                    onChange={e => setPendingQuantity(parseInt(e.target.value) || 1)}
                    style={{ ...fieldInputStyle, padding: '9px 6px', textAlign: 'center', fontWeight: 700 }}
                  />
                </div>

                <div style={{ width: '108px' }}>
                  {(() => {
                    const hasCustomPrice = pendingItem !== null && getCustomPrice(pendingItem) === pendingPrice;
                    return (
                      <>
                        <label style={{ ...fieldLabelStyle, color: hasCustomPrice ? 'var(--accent-success)' : 'var(--text-secondary)' }}>{hasCustomPrice ? 'Precio Único' : 'Precio Unit.'}</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={pendingPrice}
                          onChange={e => setPendingPrice(parseFloat(e.target.value) || 0)}
                          style={{ ...fieldInputStyle, padding: '9px 8px', border: `1px solid ${hasCustomPrice ? 'var(--accent-success)' : 'var(--border-medium)'}`, textAlign: 'right', fontWeight: 700 }}
                        />
                      </>
                    );
                  })()}
                </div>

                <div style={{ width: '100px', textAlign: 'right' }} title="ITBIS de referencia y total de la línea">
                  <div style={{ fontSize: '0.7rem', fontWeight: 600, color: 'var(--text-secondary)' }}>ITBIS {currency}{(pendingPrice * pendingQuantity * taxRateVal).toFixed(2)}</div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--accent-primary)', padding: '6px 0 4px', whiteSpace: 'nowrap' }}>
                    {currency}{(pendingPrice * pendingQuantity).toFixed(2)}
                  </div>
                </div>

                <button
                  onClick={addPendingToCart}
                  className="btn btn-primary"
                  style={{ height: '40px', padding: '0 18px', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: 700 }}
                >
                  <Plus size={17} /> Agregar
                </button>
              </div>
            </div>
          </div>

          {/* Tabla del Carrito (ocupa el alto restante, con scroll propio) */}
          <div className="card" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', padding: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 14px', borderBottom: '1px solid var(--border-light)', flexShrink: 0 }}>
              <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                Productos en la venta
                {cart.length > 0 && (
                  <span style={{ fontSize: '0.72rem', fontWeight: 700, padding: '2px 8px', borderRadius: '10px', background: 'var(--bg-app)', border: '1px solid var(--border-light)', color: 'var(--text-secondary)' }}>
                    {cartItemCount} {cartItemCount === 1 ? 'artículo' : 'artículos'}
                  </span>
                )}
              </h3>
              {cart.length > 0 && (
                <button onClick={clearCart} className="btn btn-outline" style={{ padding: '4px 10px', fontSize: '0.78rem', color: 'var(--accent-danger)', borderColor: 'var(--accent-danger)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Trash2 size={13} /> Vaciar
                </button>
              )}
            </div>

            <div className="pos-cart-scroll">
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead style={{ background: 'var(--bg-card)', position: 'sticky', top: 0, zIndex: 10 }}>
                  <tr>
                    <th style={{ padding: '7px 10px', borderBottom: '1px solid var(--border-medium)', fontSize: '0.75rem', color: 'var(--text-secondary)', width: '36px' }}>#</th>
                    <th style={{ padding: '7px 10px', borderBottom: '1px solid var(--border-medium)', fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Producto</th>
                    <th style={{ padding: '7px 10px', borderBottom: '1px solid var(--border-medium)', fontSize: '0.75rem', color: 'var(--text-secondary)', textAlign: 'center' }}>Cantidad</th>
                    <th style={{ padding: '7px 10px', borderBottom: '1px solid var(--border-medium)', fontSize: '0.75rem', color: 'var(--text-secondary)', textAlign: 'right' }}>Precio Unit.</th>
                    <th style={{ padding: '7px 10px', borderBottom: '1px solid var(--border-medium)', fontSize: '0.75rem', color: 'var(--text-secondary)', textAlign: 'right' }}>Total</th>
                    <th style={{ padding: '7px 10px', borderBottom: '1px solid var(--border-medium)', fontSize: '0.75rem', color: 'var(--text-secondary)', textAlign: 'center', width: '48px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {cart.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ padding: '32px 24px', textAlign: 'center', color: 'var(--text-muted)' }}>
                        <ShoppingCart size={28} style={{ opacity: 0.25, marginBottom: '8px' }} />
                        <p style={{ margin: 0, fontSize: '0.9rem' }}>No hay productos en la venta. Escanea o busca un producto (F2).</p>
                      </td>
                    </tr>
                  ) : (
                    cart.map((item, index) => {
                      const itemTotal = item.price * item.quantity;
                      return (
                        <tr key={item.id} style={{ borderBottom: '1px solid var(--border-light)', background: index % 2 === 0 ? 'transparent' : 'var(--bg-app)' }}>
                          <td style={{ padding: '6px 10px', fontWeight: 600, color: 'var(--text-secondary)', fontSize: '0.8rem' }}>{index + 1}</td>
                          <td style={{ padding: '6px 10px', fontSize: '0.85rem' }}>
                            <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              {item.isRepair && <Wrench size={13} color="var(--accent-primary)" />}
                              {item.name}
                              {item.isCustomPrice && <CustomPriceBadge />}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{item.isRepair ? `Servicio técnico · ${item.code || ''}` : getLocationLabel(item)}</div>
                          </td>
                          <td style={{ padding: '6px 10px', textAlign: 'center' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', background: 'var(--bg-app)', border: '1px solid var(--border-medium)', borderRadius: '6px', opacity: item.isRepair ? 0.6 : 1 }}>
                              <button onClick={() => updateQuantity(item.id, -1)} disabled={!!item.isRepair} style={{ background: 'transparent', border: 'none', padding: '3px 7px', cursor: item.isRepair ? 'default' : 'pointer', color: 'var(--text-primary)' }}><Minus size={11} /></button>
                              <span style={{ fontWeight: 700, minWidth: '24px', textAlign: 'center', fontSize: '0.85rem' }}>{item.quantity}</span>
                              <button onClick={() => updateQuantity(item.id, 1)} disabled={!!item.isRepair} style={{ background: 'transparent', border: 'none', padding: '3px 7px', cursor: item.isRepair ? 'default' : 'pointer', color: 'var(--text-primary)' }}><Plus size={11} /></button>
                            </div>
                          </td>
                          <td style={{ padding: '6px 10px', textAlign: 'right', fontSize: '0.85rem' }}>
                            {currency}{item.price.toFixed(2)}
                            {item.isCustomPrice && item.regularPrice !== item.price && (
                              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', textDecoration: 'line-through' }}>{currency}{item.regularPrice.toFixed(2)}</div>
                            )}
                          </td>
                          <td style={{ padding: '6px 10px', textAlign: 'right', fontWeight: 700, color: 'var(--accent-primary)', fontSize: '0.9rem' }}>{currency}{itemTotal.toFixed(2)}</td>
                          <td style={{ padding: '6px 10px', textAlign: 'center' }}>
                            <button onClick={() => handleRemove(item.id)} style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--accent-danger)' }} title="Eliminar"><Trash2 size={15} /></button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* ===================== COLUMNA DERECHA ===================== */}
        <div className="pos-right-col">
          <div className="card" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: 0, overflow: 'visible' }}>

            {/* Parte superior desplazable: cliente, nivel de precio, mecánico, más datos */}
            <div className="pos-side-scroll" style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '14px', position: 'relative', zIndex: 60 }}>

              {/* Cliente */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                  <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>Cliente</h3>
                  {selectedCustomer && (
                    <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      Cliente registrado
                      {customPriceCount > 0 && <span style={{ color: 'var(--accent-success)', fontWeight: 700 }}>· {customPriceCount} precio(s) único(s)</span>}
                    </div>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)', gap: '10px' }}>
                  <div style={{ position: 'relative' }}>
                    <label style={fieldLabelStyle}>Nombre del cliente</label>
                    <input
                      type="text"
                      placeholder="Público General"
                      value={clientName}
                      onChange={e => {
                        setClientName(e.target.value);
                        setSelectedCustomerId('');
                        setShowCustomerList(true);
                      }}
                      onFocus={() => setShowCustomerList(true)}
                      onBlur={() => setShowCustomerList(false)}
                      onKeyDown={e => {
                        if (!showCustomerList || customerSuggestions.length === 0 || selectedCustomerId) return;
                        // Sin esto, Enter abriría el cobro y Escape vaciaría el carrito.
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          e.stopPropagation();
                          selectCustomer(customerSuggestions[0]);
                        } else if (e.key === 'Escape') {
                          e.stopPropagation();
                          setShowCustomerList(false);
                        }
                      }}
                      style={fieldInputStyle}
                    />
                    {showCustomerList && !selectedCustomerId && customerSuggestions.length > 0 && (
                      <div style={{ position: 'absolute', top: '100%', left: 0, width: 'max(100%, 280px)', marginTop: '4px', zIndex: 10, background: 'var(--bg-card)', border: '1px solid var(--border-medium)', borderRadius: '8px', boxShadow: 'var(--shadow-lg)', overflow: 'hidden' }}>
                        {customerSuggestions.map(customer => {
                          const priceCount = Object.keys(customer.customPrices || {}).length;
                          return (
                            <div
                              key={customer.id}
                              // onMouseDown se dispara antes del blur que cierra la lista.
                              onMouseDown={e => { e.preventDefault(); selectCustomer(customer); }}
                              onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-app)'}
                              onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                              style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}
                            >
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 600, fontSize: '0.875rem' }}>{customer.name}</div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{customer.documentId}</div>
                              </div>
                              {priceCount > 0 && <CustomPriceBadge />}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div style={{ position: 'relative' }}>
                    <label style={fieldLabelStyle}>RNC / Cédula</label>
                    <input
                      type="text"
                      placeholder="Opcional"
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
                      style={{ ...fieldInputStyle, border: `1px solid ${invoiceType === 'credito' && !clientRnc ? 'var(--accent-danger)' : 'var(--border-medium)'}` }}
                    />
                    {isSearchingRnc && <div style={{ position: 'absolute', right: '10px', top: '30px', fontSize: '10px', color: 'var(--accent-primary)' }}>Buscando...</div>}
                  </div>
                </div>
              </div>

              {/* Nivel de Precio */}
              <div>
                <label style={fieldLabelStyle}>Nivel de Precio</label>
                <div style={{ display: 'flex', background: 'var(--bg-app)', padding: '3px', borderRadius: '8px', border: '1px solid var(--border-medium)', gap: '3px' }}>
                  {[
                    { id: 'normal', label: 'Público General', icon: <Users size={14} /> },
                    { id: 'frequent', label: 'Frecuente', icon: <Star size={14} /> },
                    { id: 'wholesale', label: 'Mayorista', icon: <Briefcase size={14} /> }
                  ].map(level => (
                    <button
                      key={level.id}
                      onClick={() => setPriceLevel(level.id as any)}
                      style={{
                        flex: 1,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '5px',
                        padding: '6px 4px',
                        borderRadius: '6px',
                        border: 'none',
                        background: priceLevel === level.id ? 'var(--accent-primary)' : 'transparent',
                        color: priceLevel === level.id ? '#FFFFFF' : 'var(--text-secondary)',
                        fontWeight: priceLevel === level.id ? 700 : 500,
                        cursor: 'pointer',
                        transition: 'all 0.2s ease',
                        fontSize: '0.78rem',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {level.icon}
                      {level.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Mecánico Asignado */}
              {hasFeature('mechanics') && (
                <div>
                  <label style={fieldLabelStyle}>Mecánico</label>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      onClick={() => setSelectedMechanic('')}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '5px',
                        padding: '5px 12px',
                        borderRadius: '20px',
                        border: selectedMechanic === '' ? '2px solid var(--accent-primary)' : '1px solid var(--border-medium)',
                        background: selectedMechanic === '' ? 'var(--accent-primary-alpha, rgba(37, 99, 235, 0.1))' : 'var(--bg-app)',
                        color: selectedMechanic === '' ? 'var(--accent-primary)' : 'var(--text-secondary)',
                        fontWeight: selectedMechanic === '' ? 700 : 500,
                        cursor: 'pointer',
                        transition: 'all 0.2s ease',
                        fontSize: '0.8rem'
                      }}
                    >
                      <X size={13} />
                      Ninguno
                    </button>
                    {mechanics.map(m => (
                      <button
                        key={m.id}
                        onClick={() => setSelectedMechanic(m.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '5px',
                          padding: '5px 12px',
                          borderRadius: '20px',
                          border: selectedMechanic === m.id ? '2px solid var(--accent-primary)' : '1px solid var(--border-medium)',
                          background: selectedMechanic === m.id ? 'var(--accent-primary-alpha, rgba(37, 99, 235, 0.1))' : 'var(--bg-app)',
                          color: selectedMechanic === m.id ? 'var(--accent-primary)' : 'var(--text-primary)',
                          fontWeight: selectedMechanic === m.id ? 700 : 500,
                          cursor: 'pointer',
                          transition: 'all 0.2s ease',
                          fontSize: '0.8rem'
                        }}
                      >
                        <Wrench size={13} />
                        {m.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Más datos del comprobante (colapsable; abierto en modo comprobante) */}
              <div style={{ border: '1px solid var(--border-light)', borderRadius: '8px', overflow: 'hidden' }}>
                <button
                  type="button"
                  onClick={() => setShowMoreData(v => !v)}
                  style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', padding: '8px 12px', background: 'var(--bg-app)', border: 'none', cursor: 'pointer', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.82rem' }}
                  aria-expanded={showMoreData}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <FileText size={14} color="var(--text-secondary)" />
                    Más datos del comprobante
                    {isVoucherMode && invoiceType !== 'ticket' && (
                      <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--accent-primary)' }}>· {invoiceType === 'credito' ? 'B01' : 'B02'}</span>
                    )}
                  </span>
                  {showMoreData ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>
                {showMoreData && (
                  <div style={{ padding: '10px 12px', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '10px', borderTop: '1px solid var(--border-light)' }}>
                    {isVoucherMode && (
                      <>
                        <div>
                          <label style={fieldLabelStyle}>Tipo de Factura</label>
                          <select value={invoiceType} onChange={e => setInvoiceType(e.target.value as any)} style={fieldInputStyle}>
                            <option value="ticket">Ticket Normal (Sin NCF)</option>
                            <option value="consumo">Consumo (B02)</option>
                            <option value="credito">Crédito Fiscal (B01)</option>
                          </select>
                        </div>
                        <div>
                          <label style={{ ...fieldLabelStyle, display: 'flex', alignItems: 'center', gap: '4px' }}><Calendar size={12} /> Fecha de Emisión</label>
                          <input type="date" value={saleDate} onChange={e => setSaleDate(e.target.value)} style={fieldInputStyle} />
                        </div>
                      </>
                    )}
                    <div style={{ gridColumn: '1 / -1' }}>
                      <label style={{ ...fieldLabelStyle, display: 'flex', alignItems: 'center', gap: '4px' }}><MapPin size={12} /> Dirección del cliente</label>
                      <input type="text" placeholder="Opcional" value={clientAddress} onChange={e => setClientAddress(e.target.value)} style={fieldInputStyle} />
                    </div>
                    <div style={{ gridColumn: isVoucherMode ? 'auto' : '1 / -1' }}>
                      <label style={{ ...fieldLabelStyle, display: 'flex', alignItems: 'center', gap: '4px' }}><StickyNote size={12} /> Nota / Dirección</label>
                      <input type="text" placeholder="Ej. Entregar en puerta trasera..." value={saleNote} onChange={e => setSaleNote(e.target.value)} style={fieldInputStyle} />
                    </div>
                    {isVoucherMode && (
                      <div>
                        <label style={{ ...fieldLabelStyle, display: 'flex', alignItems: 'center', gap: '4px' }}><FileText size={12} /> Documento / Referencia</label>
                        <input type="text" placeholder="Ej. Orden de compra #" value={voucherDocument} onChange={e => setVoucherDocument(e.target.value)} style={fieldInputStyle} />
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Resumen y Cobro: siempre visible al fondo */}
            <div className="pos-summary-card pos-checkout-bar" style={{ flexShrink: 0, padding: '14px 16px', borderTop: '1px solid var(--border-light)', borderRadius: '0 0 var(--radius-md, 12px) var(--radius-md, 12px)', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <h3 style={{ fontSize: '1rem', fontWeight: 700, margin: 0, color: 'var(--text-primary)' }}>Resumen</h3>
              <div className="flex-between" style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                <span>Subtotal</span>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currency}{subtotal.toFixed(2)}</span>
              </div>
              <div className="flex-between" style={{ fontSize: '0.88rem', color: 'var(--text-secondary)' }}>
                <span>ITBIS{taxEnabled ? ` (${Math.round(taxRateVal * 100)}%)` : ''}</span>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{currency}{tax.toFixed(2)}</span>
              </div>
              <div className="flex-between" style={{ paddingTop: '8px', borderTop: '2px dashed var(--border-medium)', alignItems: 'baseline' }}>
                <span style={{ fontSize: '1.15rem', fontWeight: 700 }}>Total</span>
                <span style={{ fontSize: '1.9rem', fontWeight: 800, color: 'var(--accent-primary)', lineHeight: 1.1 }}>{currency}{total.toFixed(2)}</span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '6px' }}>
                {(['Efectivo', 'Tarjeta', 'Transferencia', 'Crédito'] as const).map(method => {
                  const isActive = paymentMethod === method;
                  const isCred = method === 'Crédito';
                  return (
                    <button
                      key={method}
                      type="button"
                      onClick={() => setPaymentMethod(method)}
                      className={`btn ${isActive ? 'btn-primary' : 'btn-outline'}`}
                      style={{
                        padding: '7px 4px',
                        fontSize: '0.76rem',
                        fontWeight: 700,
                        borderRadius: '20px',
                        ...(isCred && isActive
                          ? { background: '#D97706', borderColor: '#D97706', color: '#FFFFFF' }
                          : isCred
                          ? { borderColor: '#D97706', color: '#D97706' }
                          : {}),
                      }}
                    >
                      {method}
                    </button>
                  );
                })}
              </div>
              {paymentMethod === 'Crédito' && !clientName.trim() && (
                <div style={{ fontSize: '0.74rem', color: '#D97706', fontWeight: 600, textAlign: 'center' }}>
                  Venta a crédito: indica o selecciona el cliente arriba o al confirmar.
                </div>
              )}

              <button data-guide="pos-checkout-btn" data-checkout-btn="true" className="btn btn-primary" onClick={openPaymentModal} style={{ width: '100%', padding: '14px', fontSize: '1.15rem', fontWeight: 800, borderRadius: '10px', ...(paymentMethod === 'Crédito' ? { background: '#D97706', borderColor: '#D97706' } : {}) }} disabled={cart.length === 0}>
                {paymentMethod === 'Crédito' ? 'Registrar Crédito (Enter)' : 'Cobrar (Enter)'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* --- MODALS --- */}
      {modifierItem && (
        <div className="checkout-modal-overlay" onClick={() => setModifierItem(null)} style={{ background: 'rgba(0,0,0,0.4)', zIndex: 999 }}>
          <div className="checkout-modal" onClick={e => e.stopPropagation()} style={{ width: '300px', textAlign: 'left', padding: '24px' }}>
            <h3 style={{ marginBottom: '16px', fontWeight: 700 }}>Modificar: {modifierItem.name}</h3>
            <form onSubmit={applyModifier}>
              <div style={{ marginBottom: '12px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, display: 'block', marginBottom: '4px' }}>Descuento (%)</label>
                <input type="number" min="0" max="100" value={modifierItem.discount} onChange={e => setModifierItem({...modifierItem, discount: parseInt(e.target.value) || 0})} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid var(--border-medium)' }} />
              </div>
              <div style={{ marginBottom: '20px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: 600, display: 'block', marginBottom: '4px' }}>Nota (Opcional)</label>
                <input type="text" placeholder="Ej. Sin azúcar" value={modifierItem.note} onChange={e => setModifierItem({...modifierItem, note: e.target.value})} style={{ width: '100%', padding: '8px', borderRadius: '4px', border: '1px solid var(--border-medium)' }} />
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" className="btn btn-outline" onClick={() => setModifierItem(null)} style={{ flex: 1 }}>Cancelar</button>
                <button type="submit" className="btn btn-primary" style={{ flex: 1 }}>Aplicar</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isPaymentModalOpen && createPortal(
        <div className="checkout-modal-overlay" onClick={() => setIsPaymentModalOpen(false)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 9999, padding: '16px' }}>
          <div className="checkout-modal" onClick={e => e.stopPropagation()} style={{ width: '100%', maxWidth: '450px', maxHeight: '90vh', padding: '0', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
            {/* Header */}
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-light)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-app)', flexShrink: 0 }}>
              <h2 style={{ fontSize: '1.3rem', fontWeight: 800, margin: 0 }}>Completar Pago</h2>
              <button onClick={() => setIsPaymentModalOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}><X size={24} /></button>
            </div>
            
            {/* Body */}
            <div style={{ display: 'flex', flexDirection: 'column', overflowY: 'auto', flex: 1 }}>
              <div style={{ padding: '20px', background: 'var(--bg-app)' }}>
                <div style={{ textAlign: 'center', marginBottom: '20px', padding: '16px', background: 'var(--bg-card)', borderRadius: '12px', border: '1px solid var(--border-light)' }}>
                  <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '4px', marginTop: 0 }}>Total a Pagar</p>
                  <p style={{ fontSize: '2.5rem', fontWeight: 800, color: 'var(--accent-primary)', margin: 0 }}>{currency}{total.toFixed(2)}</p>
                  {cart.some(item => item.isCustomPrice) && (
                    <p style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--accent-success)', margin: '4px 0 0' }}>
                      Incluye {cart.filter(item => item.isCustomPrice).length} precio(s) único(s) de {clientName}
                    </p>
                  )}
                </div>

                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '8px' }}>Método de Pago</label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '18px' }}>
                  {(['Efectivo', 'Tarjeta', 'Transferencia', 'Crédito'] as const).map(method => {
                    const isActive = paymentMethod === method;
                    const isCred = method === 'Crédito';
                    return (
                      <button 
                        key={method}
                        onClick={() => { setPaymentMethod(method); setAmountReceived(''); }}
                        className={`btn ${isActive ? 'btn-primary' : 'btn-outline'}`}
                        style={{
                          padding: '11px 8px',
                          fontSize: '0.9rem',
                          fontWeight: 700,
                          ...(isCred && isActive
                            ? { background: '#D97706', borderColor: '#D97706', color: '#FFFFFF' }
                            : isCred
                            ? { borderColor: '#D97706', color: '#D97706' }
                            : {}),
                        }}
                      >
                        {method}
                      </button>
                    );
                  })}
                </div>

                {paymentMethod === 'Efectivo' ? (
                  <div style={{ marginBottom: '16px', animation: 'fadeIn 0.3s ease' }}>
                    <label style={{ display: 'block', fontSize: '0.9rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '12px' }}>Monto Recibido</label>
                    <div style={{ display: 'flex', gap: '12px', marginBottom: '16px' }}>
                      <input 
                        type="text" 
                        autoFocus
                        placeholder="0.00"
                        value={amountReceived}
                        onChange={e => {
                          const val = e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.');
                          setAmountReceived(val);
                        }}
                        style={{ flex: 1, padding: '16px', fontSize: '1.5rem', fontWeight: 700, borderRadius: 'var(--radius-sm)', border: '2px solid var(--border-medium)', background: 'var(--bg-card)', color: 'var(--text-primary)', outline: 'none' }}
                      />
                      <button className="btn btn-outline" onClick={() => setAmountReceived(total.toFixed(2))} style={{ padding: '0 20px', fontWeight: 700, fontSize: '1.1rem' }}>Exacto</button>
                    </div>
                    
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginBottom: '16px' }}>
                      {[20, 50, 100, 500].map(amt => (
                        <button key={amt} onClick={() => setAmountReceived(amt.toString())} className="btn btn-outline" style={{ padding: '12px', fontSize: '1.1rem', fontWeight: 700, color: 'var(--accent-success)' }}>
                          {currency}{amt}
                        </button>
                      ))}
                    </div>

                    {amountReceived !== '' && !isNaN(parseFloat(amountReceived)) && (
                      <div style={{ background: parseFloat(amountReceived) >= total ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)', padding: '16px', borderRadius: '12px', border: `1px solid ${parseFloat(amountReceived) >= total ? 'var(--accent-success)' : 'var(--accent-danger)'}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontWeight: 700, color: 'var(--text-secondary)', fontSize: '1.1rem' }}>
                          {parseFloat(amountReceived) >= total ? 'Cambio a devolver:' : 'Falta:'}
                        </span>
                        <span style={{ fontSize: '1.8rem', fontWeight: 800, color: parseFloat(amountReceived) >= total ? 'var(--accent-success)' : 'var(--accent-danger)' }}>
                          {currency}{Math.abs(parseFloat(amountReceived) - total).toFixed(2)}
                        </span>
                      </div>
                    )}
                  </div>
                ) : paymentMethod === 'Crédito' ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '8px' }} data-ignore-pos-enter="true">
                    {/* Cliente obligatorio para crédito */}
                    <div style={{ padding: '12px', borderRadius: '10px', background: 'var(--bg-card)', border: `1px solid ${clientName.trim() ? 'var(--border-medium)' : 'var(--accent-danger)'}` }}>
                      <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: clientName.trim() ? 'var(--text-secondary)' : 'var(--accent-danger)', marginBottom: '6px' }}>
                        Cliente (Obligatorio para Crédito)
                      </label>
                      <input
                        type="text"
                        placeholder="Nombre completo del cliente..."
                        value={clientName}
                        onChange={(e) => {
                          setClientName(e.target.value);
                          setSelectedCustomerId('');
                        }}
                        style={{ width: '100%', padding: '9px 10px', borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.9rem', outline: 'none' }}
                      />
                      {!selectedCustomerId && customerSuggestions.length > 0 && (
                        <div style={{ marginTop: '6px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                          {customerSuggestions.slice(0, 4).map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => selectCustomer(c)}
                              style={{ padding: '4px 8px', borderRadius: '6px', border: '1px solid var(--accent-primary)', background: 'var(--accent-primary-light)', color: 'var(--accent-primary)', fontSize: '0.74rem', fontWeight: 700, cursor: 'pointer' }}
                            >
                              {c.name}{c.documentId ? ` (${c.documentId})` : ''}
                            </button>
                          ))}
                        </div>
                      )}
                      {selectedCustomer && (
                        <div style={{ marginTop: '5px', fontSize: '0.74rem', color: 'var(--accent-success)', fontWeight: 600 }}>
                          Cliente registrado vinculado{selectedCustomer.documentId ? ` · Doc: ${selectedCustomer.documentId}` : ''}
                        </div>
                      )}
                    </div>

                    {/* Abono inicial opcional */}
                    <div style={{ padding: '12px', borderRadius: '10px', background: 'var(--bg-card)', border: '1px solid var(--border-medium)' }}>
                      <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '6px' }}>
                        Abono Inicial (Opcional — deja 0 si queda todo a crédito)
                      </label>
                      <input
                        type="text"
                        placeholder="0.00"
                        value={creditDownPayment}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9.,]/g, '').replace(',', '.');
                          setCreditDownPayment(val);
                        }}
                        style={{ width: '100%', padding: '9px 10px', borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', fontWeight: 800, fontSize: '1.05rem', outline: 'none' }}
                      />
                      {(parseFloat(creditDownPayment) || 0) > 0 && (
                        <div style={{ marginTop: '8px' }}>
                          <span style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '5px' }}>
                            Método del abono inicial:
                          </span>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                            {(['Efectivo', 'Tarjeta', 'Transferencia'] as const).map((m) => (
                              <button
                                key={m}
                                type="button"
                                onClick={() => setCreditDownPaymentMethod(m)}
                                className={`btn ${creditDownPaymentMethod === m ? 'btn-primary' : 'btn-outline'}`}
                                style={{ padding: '6px 4px', fontSize: '0.76rem', fontWeight: 700 }}
                              >
                                {m}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Plazo y fecha límite */}
                    <div style={{ padding: '12px', borderRadius: '10px', background: 'var(--bg-card)', border: '1px solid var(--border-medium)' }}>
                      <div className="flex-between" style={{ marginBottom: '6px' }}>
                        <label style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)' }}>Plazo / Fecha límite</label>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          {[7, 15, 30, 60].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => {
                                setCreditTermDays(d);
                                setCreditDueDate(addDaysToIsoDate(toDayKey(new Date()), d));
                              }}
                              style={{
                                padding: '3px 7px',
                                borderRadius: '6px',
                                border: `1px solid ${creditTermDays === d ? '#D97706' : 'var(--border-medium)'}`,
                                background: creditTermDays === d ? 'rgba(217,119,6,0.14)' : 'var(--bg-app)',
                                color: creditTermDays === d ? '#D97706' : 'var(--text-secondary)',
                                fontSize: '0.72rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              {d}d
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="date"
                        value={creditDueDate}
                        onChange={(e) => setCreditDueDate(e.target.value)}
                        style={{ width: '100%', padding: '8px 10px', borderRadius: '8px', border: '1px solid var(--border-medium)', background: 'var(--bg-app)', color: 'var(--text-primary)', fontSize: '0.86rem', outline: 'none' }}
                      />
                    </div>

                    {/* Resumen de saldo a crédito */}
                    {(() => {
                      const dp = Math.max(0, Math.min(total, parseFloat(creditDownPayment) || 0));
                      const bal = Math.max(0, roundMoney(total - dp));
                      return (
                        <div style={{ padding: '12px 14px', borderRadius: '10px', background: 'rgba(217, 119, 6, 0.1)', border: '1px solid #D97706', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div>
                            <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#B45309' }}>Saldo Pendiente a Crédito</div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>Abono inicial: {currency}{dp.toFixed(2)}</div>
                          </div>
                          <div style={{ fontSize: '1.5rem', fontWeight: 800, color: '#B45309' }}>
                            {currency}{bal.toFixed(2)}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <div style={{ marginBottom: '16px', padding: '32px', textAlign: 'center', background: 'var(--bg-card)', border: '1px solid var(--border-light)', borderRadius: '12px' }}>
                    <CreditCard size={48} color="var(--text-muted)" style={{ marginBottom: '16px' }} />
                    <p style={{ fontSize: '1rem', color: 'var(--text-secondary)', margin: 0 }}>Esperando cobro por terminal o verificación...</p>
                  </div>
                )}
              </div>
            </div>

            {/* Footer */}
            <div style={{ padding: '16px 20px', borderTop: '1px solid var(--border-light)', background: 'var(--bg-card)' }}>
              <button 
                data-checkout-btn="true"
                className="btn btn-primary" 
                onClick={confirmPaymentFromModal}
                style={{ width: '100%', padding: '16px', fontSize: '1.12rem', fontWeight: 800, ...(paymentMethod === 'Crédito' ? { background: '#D97706', borderColor: '#D97706' } : {}) }}
              >
                {paymentMethod === 'Crédito'
                  ? `Confirmar Venta a Crédito (${currency}${total.toFixed(2)})`
                  : `Confirmar Pago de ${currency}${total.toFixed(2)}`}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {isCheckoutOpen && createPortal(
        <div className="checkout-modal-overlay" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 9999, padding: '16px' }}>
          <div className="checkout-modal" style={{ width: '100%', maxWidth: '400px', padding: '24px', display: 'flex', flexDirection: 'column', alignItems: 'center', overflow: 'hidden' }}>
            {checkoutStep === 'processing' ? (
              <>
                <div className="loader" style={{ margin: '20px' }}><svg viewBox="0 0 80 80"><circle r="32" cy="40" cx="40" id="test"></circle></svg></div>
                <h2 style={{ fontSize: '1.5rem', fontWeight: 700 }}>Procesando Pago...</h2>
                <p style={{ color: 'var(--text-secondary)' }}>Comunicando con el terminal</p>
              </>
            ) : (
              <>
                <svg className="success-checkmark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 52 52" style={{ margin: '0 auto 16px' }}>
                  <circle className="success-checkmark__circle" cx="26" cy="26" r="25" fill="none"/>
                  <path className="success-checkmark__check" fill="none" d="M14.1 27.2l7.1 7.2 16.7-16.8"/>
                </svg>
                <h2 style={{ fontSize: '1.8rem', fontWeight: 800, color: lastCompletedSale?.isCredit ? '#D97706' : 'var(--accent-success)', marginTop: '-10px' }}>
                  {lastCompletedSale?.isCredit ? '¡Crédito Registrado!' : '¡Venta Exitosa!'}
                </h2>
                {lastCompletedSale?.isCredit && (
                  <div style={{ background: 'rgba(217, 119, 6, 0.1)', padding: '14px 16px', borderRadius: '12px', border: '1px solid #D97706', margin: '12px 0', width: '100%', fontSize: '0.88rem' }}>
                    <div className="flex-between" style={{ marginBottom: '4px' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>Cliente:</span>
                      <strong>{lastCompletedSale.client}</strong>
                    </div>
                    <div className="flex-between" style={{ marginBottom: '4px' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>Abono inicial:</span>
                      <strong style={{ color: 'var(--accent-success)' }}>{currency}{(Number(lastCompletedSale.amountPaid) || 0).toFixed(2)}</strong>
                    </div>
                    <div className="flex-between" style={{ marginBottom: '4px' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>Saldo pendiente:</span>
                      <strong style={{ color: '#B45309', fontSize: '1.05rem' }}>{currency}{(Number(lastCompletedSale.balanceDue) || 0).toFixed(2)}</strong>
                    </div>
                    {lastCompletedSale.dueDate && (
                      <div className="flex-between">
                        <span style={{ color: 'var(--text-secondary)' }}>Fecha límite:</span>
                        <strong>{lastCompletedSale.dueDate}</strong>
                      </div>
                    )}
                  </div>
                )}
                {quickCash && quickCash > total && (
                  <div style={{ background: 'rgba(16, 185, 129, 0.1)', padding: '16px', borderRadius: '12px', border: '1px solid var(--accent-success)', margin: '16px 0', width: '100%' }}>
                    <p style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', marginBottom: '4px', textAlign: 'center' }}>Vuelto a entregar:</p>
                    <p style={{ fontSize: '2rem', fontWeight: 800, color: 'var(--accent-success)', textAlign: 'center', margin: 0 }}>
                      {currency}{(quickCash - total).toFixed(2)}
                    </p>
                  </div>
                )}
                <div style={{ marginTop: '16px', width: '100%' }}>
                  <button className="btn btn-outline" onClick={handlePrintTicket} style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '8px', padding: '16px', width: '100%' }}>
                    <Printer size={20} /> Imprimir Recibo
                  </button>
                </div>
                <button className="btn btn-primary" onClick={finishSale} style={{ width: '100%', padding: '16px', marginTop: '16px', fontSize: '1.1rem' }}>
                  Nueva Venta (Enter)
                </button>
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
