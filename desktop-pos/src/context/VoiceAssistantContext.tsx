import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useAuth } from './AuthContext';
import { adjustInventoryStock } from '../firebase/inventoryService';
import { addSale } from '../firebase/localSalesService';
import { logAuditEvent } from '../firebase/auditService';
import { smartSearch } from '../utils/searchEngine';
import { toDayKey } from '../utils/dateRanges';
import { printSaleTicket } from '../utils/ticketPrinter';
import { INTERACTIVE_GUIDES, InteractiveGuide } from '../config/interactiveGuides';
import {
  VoicePosAction,
  LivePosSnapshot,
  processPosVoiceTurn,
  formatTextForSpeech,
} from '../services/posVoiceBrain';

export type VoiceGender = 'female' | 'male';

export interface VoiceAiModelStatus {
  installed: boolean;
  running: boolean;
  modelName: string;
  modelSizeMb: number;
  engineReady: boolean;
}

export interface HardwareProfile {
  totalRamGb: number;
  availableRamGb: number;
  cpuThreads: number;
}

interface VoiceAssistantContextValue {
  // Estado compartido del Carrito y Comprobante con POSInterface
  cart: any[];
  setCart: React.Dispatch<React.SetStateAction<any[]>>;
  heldCarts: any[][];
  setHeldCarts: React.Dispatch<React.SetStateAction<any[][]>>;
  clientName: string;
  setClientName: React.Dispatch<React.SetStateAction<string>>;
  clientAddress: string;
  setClientAddress: React.Dispatch<React.SetStateAction<string>>;
  clientRnc: string;
  setClientRnc: React.Dispatch<React.SetStateAction<string>>;
  selectedCustomerId: string;
  setSelectedCustomerId: React.Dispatch<React.SetStateAction<string>>;
  invoiceType: 'ticket' | 'consumo' | 'credito';
  setInvoiceType: React.Dispatch<React.SetStateAction<'ticket' | 'consumo' | 'credito'>>;
  priceLevel: 'normal' | 'frequent' | 'wholesale';
  setPriceLevel: React.Dispatch<React.SetStateAction<'normal' | 'frequent' | 'wholesale'>>;
  saleNote: string;
  setSaleNote: React.Dispatch<React.SetStateAction<string>>;
  subtotal: number;
  tax: number;
  total: number;
  currency: string;

  // Activación controlada por Configuración + Permiso Premium Super Admin
  isEnabled: boolean;
  canUseVoicePremium: boolean;
  setVoiceAiEnabled: (enabled: boolean) => Promise<void>;

  // Preferencias de voz y micrófono (configuradas en Settings.tsx)
  voiceGender: VoiceGender;
  setVoiceGender: (g: VoiceGender) => void;
  handsFreeMode: boolean;
  setHandsFreeMode: (val: boolean) => void;
  autoPrintVoiceSales: boolean;
  setAutoPrintVoiceSales: (val: boolean) => void;
  availableMics: MediaDeviceInfo[];
  selectedMicId: string;
  setSelectedMicId: (id: string) => void;

  // Estado en vivo (para la barra integrada en TopNav y botón en POS)
  isListening: boolean;
  isProcessing: boolean;
  isSpeaking: boolean;
  micLevel: number;
  interimTranscript: string;
  lastHeardText: string;
  lastReplyText: string;
  micError: string | null;

  // Estado del Único Modelo Local (Qwen 2.5 1.5B)
  modelStatus: VoiceAiModelStatus;
  hardwareInfo: HardwareProfile;
  installProgress: { stage: string; percent: number } | null;
  installSingleModel: () => Promise<void>;
  uninstallSingleModel: () => Promise<void>;
  refreshModelStatus: () => Promise<void>;

  // Guía Interactiva Spotlight
  activeGuide: InteractiveGuide | null;
  guideStepIndex: number;
  startGuide: (guideId: string, speakFirstStep?: boolean) => void;
  advanceGuide: () => void;
  stopGuide: () => void;

  // Controles de Voz
  toggleListening: () => void;
  stopListening: () => void;
  stopSpeaking: () => void;
  testNaturalVoice: (gender?: VoiceGender) => void;
  sendTextCommand: (text: string) => Promise<void>;
}

const VoiceAssistantContext = createContext<VoiceAssistantContextValue | null>(null);

export const useVoiceAssistant = () => useContext(VoiceAssistantContext);

interface ProviderProps {
  children: React.ReactNode;
  inventory: any[];
  salesHistory: any[];
  setSalesHistory: React.Dispatch<React.SetStateAction<any[]>>;
  customers: any[];
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

function pickBestDominicanNeuralVoice(voices: SpeechSynthesisVoice[], gender: VoiceGender): SpeechSynthesisVoice | undefined {
  if (!voices || voices.length === 0) return undefined;

  const naturalVoices = voices.filter((v) => /natural|online|neural|google/i.test(v.name) && v.lang.toLowerCase().startsWith('es'));
  const pool = naturalVoices.length > 0 ? naturalVoices : voices.filter((v) => v.lang.toLowerCase().startsWith('es'));

  if (gender === 'female') {
    return (
      pool.find((v) => /ramona/i.test(v.name)) || // es-DO-RamonaNeural (Dominicana)
      pool.find((v) => /dalia|paloma|salome|elvira|paulina/i.test(v.name)) ||
      pool.find((v) => /es[-_](DO|PR|CO|MX|419)/i.test(v.lang)) ||
      pool[0]
    );
  } else {
    return (
      pool.find((v) => /emilio/i.test(v.name)) || // es-DO-EmilioNeural (Dominicano)
      pool.find((v) => /jorge|gonzalo|alvaro|tomas|alonso/i.test(v.name)) ||
      pool.find((v) => /es[-_](DO|PR|CO|MX|419)/i.test(v.lang)) ||
      pool[0]
    );
  }
}

export const VoiceAssistantProvider: React.FC<ProviderProps> = ({
  children,
  inventory,
  salesHistory,
  setSalesHistory,
  customers,
  showToast,
}) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { currentUser, userData, companyId, hasPremium, refreshSettings } = useAuth();
  const effectiveCompanyId = userData?.companyId || companyId || 'local';
  const canUseVoicePremium = hasPremium('voiceAI');

  // --- Estado compartido del Carrito POS ---
  const [cart, setCart] = useState<any[]>([]);
  const [heldCarts, setHeldCarts] = useState<any[][]>([]);
  const [clientName, setClientName] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [clientRnc, setClientRnc] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [invoiceType, setInvoiceType] = useState<'ticket' | 'consumo' | 'credito'>('ticket');
  const [priceLevel, setPriceLevel] = useState<'normal' | 'frequent' | 'wholesale'>('normal');
  const [saleNote, setSaleNote] = useState('');

  const currency = userData?.currency || '$';
  const taxEnabled = userData?.taxEnabled !== false;
  const baseTax = userData?.taxRate !== undefined ? userData.taxRate / 100 : 0.16;
  const taxRateVal = taxEnabled ? baseTax : 0;

  const subtotal = useMemo(
    () =>
      cart.reduce(
        (acc, item) => acc + Number(item.price || 0) * Number(item.quantity || 1) * (1 - Number(item.discount || 0) / 100),
        0
      ),
    [cart]
  );
  const tax = subtotal * taxRateVal;
  const total = parseFloat((subtotal + tax).toFixed(2));

  // --- Activación desde Configuración (apagado por defecto para no cargar recursos) ---
  const [voiceEnabledSetting, setVoiceEnabledSetting] = useState<boolean>(() => {
    try {
      const s = JSON.parse(localStorage.getItem('schopy_store_settings') || '{}');
      return s.voiceAiEnabled === true;
    } catch {
      return false;
    }
  });
  const isEnabled = voiceEnabledSetting && canUseVoicePremium;

  const [voiceGender, setVoiceGenderState] = useState<VoiceGender>(
    () => (localStorage.getItem('schopy_voice_gender') as VoiceGender) || 'female'
  );
  const [handsFreeMode, setHandsFreeModeState] = useState<boolean>(
    () => localStorage.getItem('schopy_voice_handsfree') !== 'false'
  );
  const [autoPrintVoiceSales, setAutoPrintVoiceSalesState] = useState<boolean>(
    () => localStorage.getItem('schopy_voice_autoprint') === 'true'
  );
  const [selectedMicId, setSelectedMicId] = useState<string>('');
  const [availableMics, setAvailableMics] = useState<MediaDeviceInfo[]>([]);

  const setVoiceGender = (g: VoiceGender) => {
    setVoiceGenderState(g);
    localStorage.setItem('schopy_voice_gender', g);
  };
  const setHandsFreeMode = (v: boolean) => {
    setHandsFreeModeState(v);
    localStorage.setItem('schopy_voice_handsfree', String(v));
  };
  const setAutoPrintVoiceSales = (v: boolean) => {
    setAutoPrintVoiceSalesState(v);
    localStorage.setItem('schopy_voice_autoprint', String(v));
  };

  // --- Estado de Voz en vivo + Modelo Único + Guía Interactiva ---
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [lastHeardText, setLastHeardText] = useState('');
  const [lastReplyText, setLastReplyText] = useState('');
  const [micError, setMicError] = useState<string | null>(null);

  const [activeGuide, setActiveGuide] = useState<InteractiveGuide | null>(null);
  const [guideStepIndex, setGuideStepIndex] = useState(0);

  const [hardwareInfo, setHardwareInfo] = useState<HardwareProfile>({
    totalRamGb: 8.0,
    availableRamGb: 3.8,
    cpuThreads: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency || 4 : 4,
  });

  const [modelStatus, setModelStatus] = useState<VoiceAiModelStatus>({
    installed: false,
    running: false,
    modelName: 'Qwen 2.5 · 1.5B (Optimizado 8GB RAM)',
    modelSizeMb: 0,
    engineReady: false,
  });

  const [installProgress, setInstallProgress] = useState<{ stage: string; percent: number } | null>(null);

  const latestRef = useRef({
    inventory,
    salesHistory,
    customers,
    cart,
    heldCarts,
    clientName,
    clientAddress,
    clientRnc,
    selectedCustomerId,
    invoiceType,
    priceLevel,
    saleNote,
    subtotal,
    tax,
    total,
    currency,
    taxRateVal,
    isEnabled,
    voiceGender,
    handsFreeMode,
    autoPrintVoiceSales,
    isSpeaking,
    isProcessing,
    isListening,
    locationPathname: location.pathname,
  });

  useEffect(() => {
    latestRef.current = {
      inventory,
      salesHistory,
      customers,
      cart,
      heldCarts,
      clientName,
      clientAddress,
      clientRnc,
      selectedCustomerId,
      invoiceType,
      priceLevel,
      saleNote,
      subtotal,
      tax,
      total,
      currency,
      taxRateVal,
      isEnabled,
      voiceGender,
      handsFreeMode,
      autoPrintVoiceSales,
      isSpeaking,
      isProcessing,
      isListening,
      locationPathname: location.pathname,
    };
  });

  // Precargar lista de voces naturales del WebView2
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.getVoices();
    const onVoicesChanged = () => window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', onVoicesChanged);
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', onVoicesChanged);
  }, []);

  // Detectar hardware y estado del único modelo local
  const refreshModelStatus = useCallback(async () => {
    try {
      const [hw, st] = await Promise.all([
        invoke<HardwareProfile>('get_system_hardware_info'),
        invoke<VoiceAiModelStatus>('get_voice_ai_status'),
      ]);
      if (hw) setHardwareInfo(hw);
      if (st) setModelStatus(st);
    } catch {
      // Modo navegador dev sin Tauri
    }
  }, []);

  useEffect(() => {
    refreshModelStatus();
    let unlisten: (() => void) | null = null;
    listen<{ stage: string; percent: number }>('voice-ai-install-progress', (ev) => {
      setInstallProgress({
        stage: ev.payload.stage,
        percent: ev.payload.percent,
      });
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      unlisten?.();
    };
  }, [refreshModelStatus]);

  // Encender/apagar motor local automáticamente según el switch de Configuración
  useEffect(() => {
    if (isEnabled && modelStatus.installed && !modelStatus.running) {
      invoke('start_voice_ai_engine')
        .then(() => refreshModelStatus())
        .catch(() => {});
    } else if (!isEnabled && modelStatus.running) {
      invoke('stop_voice_ai_engine')
        .then(() => refreshModelStatus())
        .catch(() => {});
    }
  }, [isEnabled, modelStatus.installed, modelStatus.running, refreshModelStatus]);

  // Enumerar micrófonos
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const load = async () => {
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        setAvailableMics(devs.filter((d) => d.kind === 'audioinput'));
      } catch {}
    };
    load();
    navigator.mediaDevices.addEventListener?.('devicechange', load);
    return () => navigator.mediaDevices.removeEventListener?.('devicechange', load);
  }, []);

  const setVoiceAiEnabled = useCallback(
    async (enabled: boolean) => {
      if (enabled && !canUseVoicePremium) {
        showToast('El Asistente de Voz IA es una función Premium. Contacta a soporte para activarla.', 'info');
        return;
      }
      setVoiceEnabledSetting(enabled);
      try {
        const current = JSON.parse(localStorage.getItem('schopy_store_settings') || '{}');
        current.voiceAiEnabled = enabled;
        localStorage.setItem('schopy_store_settings', JSON.stringify(current));
        refreshSettings();
      } catch {}

      if (!enabled) {
        stopListening();
        stopSpeaking();
        setActiveGuide(null);
        await invoke('stop_voice_ai_engine').catch(() => {});
        await refreshModelStatus();
      } else {
        await invoke('start_voice_ai_engine').catch(() => {});
        await refreshModelStatus();
      }
    },
    [canUseVoicePremium, refreshSettings, refreshModelStatus, showToast]
  );

  const installSingleModel = useCallback(async () => {
    setInstallProgress({ stage: 'Preparando instalación del modelo único...', percent: 5 });
    try {
      await invoke<string>('install_voice_ai_model');
      setInstallProgress(null);
      await invoke('start_voice_ai_engine').catch(() => {});
      await refreshModelStatus();
      showToast('¡Asistente de Voz IA instalado y listo en esta PC!', 'success');
    } catch (err: any) {
      setInstallProgress(null);
      showToast(err?.toString() || 'No se pudo completar la instalación del modelo.', 'error');
    }
  }, [refreshModelStatus, showToast]);

  const uninstallSingleModel = useCallback(async () => {
    try {
      await invoke<string>('uninstall_voice_ai_model');
      await refreshModelStatus();
      showToast('Modelo eliminado y espacio en disco liberado.', 'info');
    } catch (err: any) {
      showToast(err?.toString() || 'Error al desinstalar el modelo.', 'error');
    }
  }, [refreshModelStatus, showToast]);

  // --- Voz Natural Dominicana (TTS) ---
  const stopSpeaking = useCallback(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  const speakReply = useCallback((rawText: string, genderOverride?: VoiceGender) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const cleanSpoken = formatTextForSpeech(rawText, latestRef.current.currency);
    if (!cleanSpoken) return;

    const utter = new SpeechSynthesisUtterance(cleanSpoken);
    const voices = window.speechSynthesis.getVoices();
    const chosen = pickBestDominicanNeuralVoice(voices, genderOverride || latestRef.current.voiceGender);

    if (chosen) {
      utter.voice = chosen;
      utter.lang = chosen.lang;
    } else {
      utter.lang = 'es-DO';
    }

    utter.rate = 1.03;
    utter.pitch = 1.0;
    utter.onstart = () => setIsSpeaking(true);
    utter.onend = () => setIsSpeaking(false);
    utter.onerror = () => setIsSpeaking(false);

    window.speechSynthesis.speak(utter);
  }, []);

  const testNaturalVoice = useCallback(
    (gender?: VoiceGender) => {
      speakReply('¡Hola! Soy tu asistente de voz en Schopy POS. Estoy listo para ayudarte a vender, revisar tu inventario y guiarte por el sistema.', gender);
    },
    [speakReply]
  );

  // --- Guía Interactiva Visual ---
  const startGuide = useCallback(
    (guideId: string, speakFirstStep = false) => {
      const found = INTERACTIVE_GUIDES.find((g) => g.id === guideId);
      if (!found) return;
      setActiveGuide(found);
      setGuideStepIndex(0);
      if (speakFirstStep && found.steps[0]?.spoken) {
        speakReply(found.steps[0].spoken);
      }
    },
    [speakReply]
  );

  const stopGuide = useCallback(() => {
    setActiveGuide(null);
    setGuideStepIndex(0);
  }, []);

  const advanceGuide = useCallback(() => {
    setActiveGuide((curr) => {
      if (!curr) return null;
      setGuideStepIndex((prevIdx) => {
        const nextIdx = prevIdx + 1;
        if (nextIdx >= curr.steps.length) {
          setActiveGuide(null);
          speakReply('¡Excelente! Ya completaste los pasos. Si necesitas otra guía, solo pregúntame.');
          return 0;
        }
        const nextStep = curr.steps[nextIdx];
        if (nextStep?.spoken) speakReply(nextStep.spoken);
        return nextIdx;
      });
      return curr;
    });
  }, [speakReply]);

  // --- Ejecutor de Acciones Reales POS ---
  const executePosActions = useCallback(
    async (actions: VoicePosAction[]): Promise<string | undefined> => {
      const state = latestRef.current;
      let workingCart = [...state.cart];
      let workingClientName = state.clientName;
      let workingClientRnc = state.clientRnc;
      let workingCustomerId = state.selectedCustomerId;
      let workingClientAddress = state.clientAddress;
      let workingInvoiceType = state.invoiceType;
      let workingPriceLevel = state.priceLevel;

      const getEffectivePrice = (product: any, level: string, custId: string) => {
        const cust = state.customers.find((c) => c.id === custId);
        const customPrice = cust?.customPrices?.[product.id];
        if (customPrice && customPrice > 0) return Number(customPrice);
        if (level === 'frequent' && product.priceFrequent) return parseFloat(product.priceFrequent);
        if (level === 'wholesale' && product.priceWholesale) return parseFloat(product.priceWholesale);
        return parseFloat(product.price) || 0;
      };

      const added: string[] = [];
      const notFound: string[] = [];
      let overrideReply: string | undefined;
      let completedCheckout = false;

      for (const action of actions) {
        switch (action.type) {
          case 'START_GUIDE': {
            startGuide(action.guideId);
            break;
          }
          case 'ADD_ITEM': {
            const matches = smartSearch(state.inventory, action.query, ['name', 'code', 'referenceCode', 'category']);
            if (matches.length === 0) {
              notFound.push(action.query);
              break;
            }
            const product = matches[0];
            const qty = Math.max(1, Number(action.quantity) || 1);
            const unitPrice = getEffectivePrice(product, workingPriceLevel, workingCustomerId);
            const idx = workingCart.findIndex((c) => c.id === product.id);
            if (idx >= 0) {
              workingCart[idx] = { ...workingCart[idx], quantity: Number(workingCart[idx].quantity || 1) + qty, price: unitPrice };
            } else {
              workingCart.push({
                ...product,
                price: unitPrice,
                regularPrice: parseFloat(product.price) || 0,
                isCustomPrice: false,
                quantity: qty,
                discount: action.discount || 0,
                note: '',
              });
            }
            added.push(`${qty} ${product.name}`);
            break;
          }
          case 'REMOVE_ITEM': {
            if (workingCart.length === 0) break;
            if (/ultimo|último/i.test(action.query)) {
              workingCart.pop();
            } else {
              const target = smartSearch(workingCart, action.query, ['name', 'code'])[0];
              if (target) workingCart = workingCart.filter((i) => i.id !== target.id);
            }
            break;
          }
          case 'APPLY_DISCOUNT': {
            const pct = Math.min(100, Math.max(0, Number(action.discount) || 0));
            if (action.query) {
              const target = smartSearch(workingCart, action.query, ['name', 'code'])[0];
              if (target) workingCart = workingCart.map((i) => (i.id === target.id ? { ...i, discount: pct } : i));
            } else {
              workingCart = workingCart.map((i) => ({ ...i, discount: pct }));
            }
            break;
          }
          case 'CLEAR_CART': {
            workingCart = [];
            break;
          }
          case 'PAUSE_SALE': {
            if (workingCart.length > 0) {
              setHeldCarts((prev) => [...prev, workingCart]);
              workingCart = [];
            }
            break;
          }
          case 'RESUME_SALE': {
            if (state.heldCarts.length > 0) {
              workingCart = state.heldCarts[state.heldCarts.length - 1];
              setHeldCarts((prev) => prev.slice(0, -1));
            }
            break;
          }
          case 'SET_CLIENT': {
            if (action.name) {
              const matchedCust = smartSearch(state.customers, action.name, ['name', 'documentId'])[0];
              if (matchedCust) {
                workingCustomerId = matchedCust.id;
                workingClientName = matchedCust.name;
                workingClientRnc = matchedCust.documentId || workingClientRnc;
                workingClientAddress = matchedCust.address || workingClientAddress;
              } else {
                workingClientName = action.name;
              }
            }
            if (action.rnc) workingClientRnc = action.rnc;
            break;
          }
          case 'SET_INVOICE_TYPE': {
            workingInvoiceType = action.invoiceType;
            break;
          }
          case 'SET_PRICE_LEVEL': {
            workingPriceLevel = action.priceLevel;
            workingCart = workingCart.map((item) => {
              const invProd = state.inventory.find((p) => p.id === item.id) || item;
              return { ...item, price: getEffectivePrice(invProd, workingPriceLevel, workingCustomerId) };
            });
            break;
          }
          case 'OPEN_DRAWER': {
            if (userData?.printerName) {
              await invoke('open_cash_drawer', { printerName: userData.printerName }).catch(() => {});
            } else {
              overrideReply = 'No tienes una impresora configurada en Ajustes para abrir la gaveta.';
            }
            break;
          }
          case 'PRINT_LAST_INVOICE': {
            let target = state.salesHistory[0];
            if (action.query) {
              const m = smartSearch(state.salesHistory, action.query, ['id', 'client', 'clientRnc', 'ncf'])[0];
              if (m) target = m;
            }
            if (target) {
              printSaleTicket(
                target,
                {
                  companyName: userData?.companyName || 'Mi Negocio',
                  address: userData?.address || '',
                  phone: userData?.phone || '',
                  taxId: userData?.taxId || '',
                  ticketFooter: userData?.ticketFooter || '¡Gracias por su compra!',
                  cashierName: currentUser?.name || 'Caja',
                  currency: state.currency,
                  logoUrl: userData?.logoUrl,
                },
                true
              );
              overrideReply = `Listo, imprimiendo la factura ${target.id} por ${state.currency}${Number(target.total || 0).toFixed(2)}.`;
            } else {
              overrideReply = 'Todavía no hay facturas guardadas para imprimir.';
            }
            break;
          }
          case 'CHECKOUT': {
            if (workingCart.length === 0) {
              overrideReply = 'El carrito está vacío. Dime primero qué productos quieres facturar.';
              break;
            }
            if (workingInvoiceType === 'credito' && !workingClientRnc) {
              overrideReply = 'Para Crédito Fiscal necesito el R N C o cédula del cliente.';
              break;
            }
            const newSub = workingCart.reduce(
              (acc, it) => acc + Number(it.price || 0) * Number(it.quantity || 1) * (1 - Number(it.discount || 0) / 100),
              0
            );
            const newTotal = parseFloat((newSub * (1 + state.taxRateVal)).toFixed(2));
            const method = action.paymentMethod || 'Efectivo';

            if (method === 'Efectivo' && action.cashReceived !== undefined && action.cashReceived < newTotal) {
              overrideReply = `El total es ${state.currency}${newTotal.toFixed(2)}, así que ${state.currency}${action.cashReceived.toFixed(2)} no alcanza.`;
              break;
            }

            let generatedNcf = '';
            if (workingInvoiceType === 'consumo' || workingInvoiceType === 'credito') {
              try {
                const settings = JSON.parse(localStorage.getItem('schopy_store_settings') || '{}');
                if (workingInvoiceType === 'credito') {
                  const seq = settings.ncfCreditoSequence || 1;
                  generatedNcf = `B01${String(seq).padStart(8, '0')}`;
                  settings.ncfCreditoSequence = seq + 1;
                } else {
                  const seq = settings.ncfConsumoSequence || 1;
                  generatedNcf = `B02${String(seq).padStart(8, '0')}`;
                  settings.ncfConsumoSequence = seq + 1;
                }
                localStorage.setItem('schopy_store_settings', JSON.stringify(settings));
              } catch {}
            }

            const cashReceived =
              method === 'Efectivo' ? (action.cashReceived && action.cashReceived >= newTotal ? action.cashReceived : newTotal) : 0;
            const changeDue = cashReceived > newTotal ? parseFloat((cashReceived - newTotal).toFixed(2)) : 0;

            const newSale = {
              id: `TRX-${Math.floor(100000 + Math.random() * 900000)}`,
              items: [...workingCart],
              total: newTotal,
              client: workingClientName,
              customerId: workingCustomerId || null,
              clientRnc: workingClientRnc,
              ncf: generatedNcf,
              invoiceType: workingInvoiceType,
              address: workingClientAddress,
              note: state.saleNote,
              paymentMethod: method,
              cashReceived: cashReceived || undefined,
              priceLevel: workingPriceLevel,
              date: toDayKey(new Date()),
              time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            };

            setSalesHistory((prev) => [newSale, ...prev]);
            if (effectiveCompanyId) addSale(effectiveCompanyId, newSale).catch(() => {});

            workingCart.forEach((item) => {
              const invItem = state.inventory.find((i) => i.id === item.id);
              const qty = Number(item.quantity) || 0;
              if (invItem && qty > 0) adjustInventoryStock(invItem.id, -qty).catch(() => {});
            });

            if (method === 'Efectivo' && userData?.autoOpenDrawer && userData?.printerName) {
              invoke('open_cash_drawer', { printerName: userData.printerName }).catch(() => {});
            }

            if (currentUser && effectiveCompanyId) {
              logAuditEvent(
                effectiveCompanyId,
                currentUser.uid || currentUser.id,
                userData?.name || 'Usuario Local',
                'Venta por Voz IA',
                `Factura #${newSale.id} por ${state.currency}${newTotal.toFixed(2)} (${method}).`,
                'info'
              );
            }

            if (action.printInvoice || state.autoPrintVoiceSales) {
              printSaleTicket(newSale, {
                companyName: userData?.companyName || 'Mi Negocio',
                address: userData?.address || '',
                phone: userData?.phone || '',
                taxId: userData?.taxId || '',
                ticketFooter: userData?.ticketFooter || '¡Gracias por su compra!',
                cashierName: currentUser?.name || 'Caja',
                currency: state.currency,
                logoUrl: userData?.logoUrl,
              });
            }

            showToast(`Factura #${newSale.id} completada (${state.currency}${newTotal.toFixed(2)})`, 'success');
            completedCheckout = true;
            workingCart = [];
            workingClientName = '';
            workingClientRnc = '';
            workingCustomerId = '';
            workingInvoiceType = 'ticket';

            overrideReply = `¡Listo! Factura completada por ${state.currency}${newTotal.toFixed(2)} en ${method}.${changeDue > 0 ? ` El cambio a devolver es ${state.currency}${changeDue.toFixed(2)}.` : ''}`;
            break;
          }
          case 'NAVIGATE': {
            navigate(action.path);
            break;
          }
        }
      }

      setCart(workingCart);
      setClientName(workingClientName);
      setClientRnc(workingClientRnc);
      setSelectedCustomerId(workingCustomerId);
      setClientAddress(workingClientAddress);
      setInvoiceType(workingInvoiceType);
      setPriceLevel(workingPriceLevel);

      if (!completedCheckout && (added.length > 0 || notFound.length > 0)) {
        const newSub = workingCart.reduce(
          (acc, it) => acc + Number(it.price || 0) * Number(it.quantity || 1) * (1 - Number(it.discount || 0) / 100),
          0
        );
        const newTotal = parseFloat((newSub * (1 + state.taxRateVal)).toFixed(2));
        let msg = '';
        if (added.length > 0) msg += `Agregué ${added.join(', ')}. El total va en ${state.currency}${newTotal.toFixed(2)}. `;
        if (notFound.length > 0) msg += `No encontré ${notFound.join(', ')}. `;
        if (added.length > 0) msg += '¿Algo más o facturamos?';
        overrideReply = msg.trim();

        if (state.locationPathname !== '/pos' && state.locationPathname !== '/voucher-pos') {
          navigate(workingInvoiceType !== 'ticket' ? '/voucher-pos' : '/pos');
        }
      }

      return overrideReply;
    },
    [effectiveCompanyId, userData, currentUser, navigate, setSalesHistory, showToast, startGuide]
  );

  // --- Procesamiento de Turno ---
  const handleUtterance = useCallback(
    async (rawText: string) => {
      const clean = rawText.trim();
      if (!clean) return;
      stopSpeaking();
      setInterimTranscript('');
      setLastHeardText(clean);
      setIsProcessing(true);

      try {
        const st = latestRef.current;
        const posSnapshot: LivePosSnapshot = {
          cart: st.cart,
          subtotal: st.subtotal,
          tax: st.tax,
          total: st.total,
          currency: st.currency,
          clientName: st.clientName,
          clientRnc: st.clientRnc,
          invoiceType: st.invoiceType,
          priceLevel: st.priceLevel,
          isVoucherMode: st.locationPathname === '/voucher-pos',
          heldCartsCount: st.heldCarts.length,
        };

        const out = await processPosVoiceTurn({
          utterance: clean,
          inventory: st.inventory,
          salesHistory: st.salesHistory,
          customers: st.customers,
          posSnapshot,
          companyName: userData?.companyName || 'Schopy POS',
          ownerName: userData?.name || 'Dueño',
        });

        let finalReply = out.reply;
        if (out.actions.length > 0) {
          const execReply = await executePosActions(out.actions);
          if (execReply) finalReply = execReply;
        }

        setLastReplyText(finalReply);
        setIsProcessing(false);
        speakReply(finalReply);
      } catch {
        setIsProcessing(false);
        const msg = 'Hubo un problema procesando tu solicitud, intenta de nuevo.';
        setLastReplyText(msg);
        speakReply(msg);
      }
    },
    [userData, executePosActions, speakReply, stopSpeaking]
  );

  // --- Micrófono + VAD Barge-In + Reconocimiento en Español ---
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const recognitionRef = useRef<any>(null);
  const activeListeningRef = useRef(false);

  const stopListening = useCallback(() => {
    activeListeningRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.abort();
      } catch {}
      recognitionRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close();
      } catch {}
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setMicLevel(0);
    setInterimTranscript('');
    setIsListening(false);
  }, []);

  const startListening = useCallback(async () => {
    if (!latestRef.current.isEnabled) {
      showToast('Activa el Asistente de Voz IA en Configuración primero.', 'info');
      return;
    }
    setMicError(null);
    stopSpeaking();

    const SpeechRecognitionAPI = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognitionAPI) {
      setMicError('Tu sistema no expone reconocimiento de voz nativo. Usa la barra superior para escribir comandos.');
      return;
    }

    try {
      // Capturar nivel de micrófono para barra de ondas y barge-in
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            ...(selectedMicId ? { deviceId: { exact: selectedMicId } } : {}),
          },
        });
        streamRef.current = stream;
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);

        let bargeFrames = 0;
        const tick = () => {
          if (!activeListeningRef.current) return;
          analyser.getByteTimeDomainData(data);
          let sum = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sum += v * v;
          }
          const rms = Math.sqrt(sum / data.length);
          setMicLevel(Math.min(100, Math.round(rms * 420)));
          if (latestRef.current.isSpeaking) {
            if (rms > 0.08) {
              bargeFrames++;
              if (bargeFrames >= 4) {
                stopSpeaking();
                bargeFrames = 0;
              }
            } else {
              bargeFrames = 0;
            }
          }
          requestAnimationFrame(tick);
        };
        activeListeningRef.current = true;
        requestAnimationFrame(tick);
      } else {
        activeListeningRef.current = true;
      }

      setIsListening(true);

      const rec = new SpeechRecognitionAPI();
      rec.lang = 'es-DO';
      rec.continuous = true;
      rec.interimResults = true;

      rec.onresult = (event: any) => {
        if (latestRef.current.isSpeaking) return;
        let interim = '';
        let finalText = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) finalText += event.results[i][0].transcript;
          else interim += event.results[i][0].transcript;
        }
        if (interim) setInterimTranscript(interim);
        if (finalText.trim()) {
          setInterimTranscript('');
          handleUtterance(finalText.trim());
          if (!latestRef.current.handsFreeMode) {
            stopListening();
          }
        }
      };

      rec.onerror = (ev: any) => {
        if (ev?.error === 'not-allowed') {
          setMicError('Permiso de micrófono bloqueado en Windows.');
          stopListening();
        }
      };

      rec.onend = () => {
        if (activeListeningRef.current && latestRef.current.handsFreeMode) {
          try {
            rec.start();
          } catch {}
        }
      };

      rec.start();
      recognitionRef.current = rec;
    } catch {
      setMicError('No se pudo activar el micrófono.');
      stopListening();
    }
  }, [selectedMicId, showToast, stopSpeaking, handleUtterance, stopListening]);

  const toggleListening = useCallback(() => {
    if (latestRef.current.isListening) stopListening();
    else startListening();
  }, [startListening, stopListening]);

  const sendTextCommand = useCallback(
    async (text: string) => {
      await handleUtterance(text);
    },
    [handleUtterance]
  );

  // Atajo global F4 solo cuando el Asistente de Voz esté activado en Configuración
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F4' && latestRef.current.isEnabled) {
        e.preventDefault();
        toggleListening();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleListening]);

  // Si el Super Admin o Configuración desactiva Voz IA en tiempo real, detener escucha/voz/guía al instante
  useEffect(() => {
    if (!isEnabled) {
      stopListening();
      stopSpeaking();
      setActiveGuide(null);
    }
  }, [isEnabled, stopListening, stopSpeaking]);

  useEffect(() => {
    return () => {
      stopListening();
      stopSpeaking();
    };
  }, [stopListening, stopSpeaking]);

  const value: VoiceAssistantContextValue = {
    cart,
    setCart,
    heldCarts,
    setHeldCarts,
    clientName,
    setClientName,
    clientAddress,
    setClientAddress,
    clientRnc,
    setClientRnc,
    selectedCustomerId,
    setSelectedCustomerId,
    invoiceType,
    setInvoiceType,
    priceLevel,
    setPriceLevel,
    saleNote,
    setSaleNote,
    subtotal,
    tax,
    total,
    currency,

    isEnabled,
    canUseVoicePremium,
    setVoiceAiEnabled,

    voiceGender,
    setVoiceGender,
    handsFreeMode,
    setHandsFreeMode,
    autoPrintVoiceSales,
    setAutoPrintVoiceSales,
    availableMics,
    selectedMicId,
    setSelectedMicId,

    isListening,
    isProcessing,
    isSpeaking,
    micLevel,
    interimTranscript,
    lastHeardText,
    lastReplyText,
    micError,

    modelStatus,
    hardwareInfo,
    installProgress,
    installSingleModel,
    uninstallSingleModel,
    refreshModelStatus,

    activeGuide,
    guideStepIndex,
    startGuide,
    advanceGuide,
    stopGuide,

    toggleListening,
    stopListening,
    stopSpeaking,
    testNaturalVoice,
    sendTextCommand,
  };

  return <VoiceAssistantContext.Provider value={value}>{children}</VoiceAssistantContext.Provider>;
};
