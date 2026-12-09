import { useState, useEffect } from 'react';
import { subscribeToSales } from '../firebase/localSalesService';
import { subscribeToMechanics } from '../firebase/localMechanicsService';

const MONTH_NAMES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const DAY_NAMES = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];

const round2 = (v: number) => Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;

// Filter helpers
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return startOfDay(d); };

export type TimeFilter = '1 D' | '1 S' | '1 M' | '6 M' | '1 A' | 'TODO';

const getFilterDate = (filter: TimeFilter): Date | null => {
  const now = new Date();
  switch (filter) {
    case '1 D': return startOfDay(now);
    case '1 S': return daysAgo(7);
    case '1 M': return daysAgo(30);
    case '6 M': return daysAgo(180);
    case '1 A': return daysAgo(365);
    case 'TODO': return null;
  }
};

const parseSaleDate = (sale: any): Date => {
  if (sale.createdAt) {
    const d = new Date(sale.createdAt);
    if (!isNaN(d.getTime())) return d;
  }
  if (sale.date) {
    const d = new Date(`${String(sale.date).slice(0, 10)}T12:00:00`);
    if (!isNaN(d.getTime())) return d;
  }
  return new Date();
};

const buildDashboard = (salesList: any[], mechanicsList: any[], filter: TimeFilter) => {
  const filterDate = getFilterDate(filter);
  const filtered = filterDate
    ? salesList.filter((s) => parseSaleDate(s) >= filterDate && s.status !== 'returned')
    : salesList.filter((s) => s.status !== 'returned');

  // Mechanic stats
  const mechanicStats: Record<string, { salesCount: number; totalSales: number; name: string }> = {};
  mechanicsList.forEach((m) => {
    mechanicStats[m.id] = { salesCount: 0, totalSales: 0, name: m.name };
  });

  let totalRev = 0;
  let totalSubtotalNet = 0;
  let totalTax = 0;
  let totalCost = 0;
  let creditPending = 0;

  const revenueByMonth: Record<string, number> = {};
  const subtotalByMonth: Record<string, number> = {};
  const taxByMonth: Record<string, number> = {};
  const costByMonth: Record<string, number> = {};
  const revenueByDay: Record<string, number> = {};
  const productStats: Record<string, { name: string; sold: number; revenue: number; cost: number }> = {};
  const paymentMethods: Record<string, number> = { Efectivo: 0, Tarjeta: 0, Transferencia: 0, Crédito: 0 };
  const customerStats: Record<string, { name: string; purchases: number; totalSpent: number }> = {};

  filtered.forEach((sale) => {
    const saleTotal = round2(Number(sale.total) || 0);
    totalRev = round2(totalRev + saleTotal);
    const d = parseSaleDate(sale);

    // Clave YYYY-MM (01..12) para ordenar cronológicamente sin mezclar años
    const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    revenueByMonth[mk] = round2((revenueByMonth[mk] || 0) + saleTotal);

    const dk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    revenueByDay[dk] = round2((revenueByDay[dk] || 0) + saleTotal);

    // Productos, descuentos, impuestos y costos reales (sin inflar ganancia con el ITBIS)
    let saleNetItems = 0;
    let saleCost = 0;
    if (sale.items && Array.isArray(sale.items) && sale.items.length > 0) {
      sale.items.forEach((item: any) => {
        const key = item.id || item.name;
        if (!productStats[key]) {
          productStats[key] = { name: item.name || 'Sin nombre', sold: 0, revenue: 0, cost: 0 };
        }
        const qty = Number(item.quantity) || 1;
        const price = Number(item.price) || 0;
        const discountPct = Number(item.discount) || 0;
        const cost = Number(item.costPrice) || 0;
        const lineNet = round2(price * qty * (1 - discountPct / 100));
        const lineCost = round2(cost * qty);

        productStats[key].sold += qty;
        productStats[key].revenue = round2(productStats[key].revenue + lineNet);
        productStats[key].cost = round2(productStats[key].cost + lineCost);

        saleNetItems = round2(saleNetItems + lineNet);
        saleCost = round2(saleCost + lineCost);
      });
    } else {
      saleNetItems = saleTotal;
    }

    const saleTax = saleTotal >= saleNetItems ? round2(saleTotal - saleNetItems) : 0;
    const effectiveNet = saleTax > 0 ? saleNetItems : saleTotal;

    totalSubtotalNet = round2(totalSubtotalNet + effectiveNet);
    totalTax = round2(totalTax + saleTax);
    totalCost = round2(totalCost + saleCost);

    subtotalByMonth[mk] = round2((subtotalByMonth[mk] || 0) + effectiveNet);
    taxByMonth[mk] = round2((taxByMonth[mk] || 0) + saleTax);
    costByMonth[mk] = round2((costByMonth[mk] || 0) + saleCost);

    // Mecánicos
    if (sale.mechanicId && mechanicStats[sale.mechanicId]) {
      mechanicStats[sale.mechanicId].salesCount += 1;
      mechanicStats[sale.mechanicId].totalSales = round2(mechanicStats[sale.mechanicId].totalSales + saleTotal);
    }

    // Método de pago y saldo a crédito
    const method = sale.paymentMethod || 'Efectivo';
    paymentMethods[method] = round2((paymentMethods[method] || 0) + saleTotal);
    if (sale.isCredit || String(method).toLowerCase() === 'crédito' || String(method).toLowerCase() === 'credito') {
      const bal = sale.balanceDue !== undefined ? Number(sale.balanceDue) : Math.max(0, saleTotal - (Number(sale.amountPaid) || 0));
      if (bal > 0) creditPending = round2(creditPending + bal);
    }

    // Clientes
    const clientName = sale.client || sale.clientName;
    if (clientName && String(clientName).trim()) {
      if (!customerStats[clientName]) customerStats[clientName] = { name: clientName, purchases: 0, totalSpent: 0 };
      customerStats[clientName].purchases += 1;
      customerStats[clientName].totalSpent = round2(customerStats[clientName].totalSpent + saleTotal);
    }
  });

  // Limpiar Crédito del mapa si no hubo ventas a crédito todavía para no ensuciar gráficos vacíos
  if (paymentMethods['Crédito'] === 0) {
    delete paymentMethods['Crédito'];
  }

  // Granularidad de ingresos
  let revenueArr: any[];
  if (filter === '1 D' || filter === '1 S') {
    revenueArr = Object.entries(revenueByDay)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key]) => {
        const d = new Date(key + 'T00:00:00');
        return { name: filter === '1 D' ? key.slice(5) : DAY_NAMES[d.getDay()], uv: revenueByDay[key] };
      });
  } else {
    revenueArr = Object.entries(revenueByMonth)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, val]) => {
        const [yr, moStr] = key.split('-');
        const monthIdx = Math.max(0, Math.min(11, parseInt(moStr, 10) - 1));
        return { name: `${MONTH_NAMES[monthIdx]} ${yr.slice(-2)}`, uv: val };
      });
  }
  if (revenueArr.length === 0) revenueArr.push({ name: MONTH_NAMES[new Date().getMonth()], uv: 0 });

  // Top productos (exacto con descuentos aplicados)
  const topProducts = Object.values(productStats)
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 10);

  // Estado financiero COMPLETO de todos los meses del filtro (SIN cortar a 7 meses y SIN redondear a entero)
  const financialsArr = Object.entries(revenueByMonth)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, val]) => {
      const [yr, moStr] = key.split('-');
      const monthIdx = Math.max(0, Math.min(11, parseInt(moStr, 10) - 1));
      const subtotal = round2(subtotalByMonth[key] || val);
      const impuesto = round2(taxByMonth[key] || 0);
      const costos = round2(costByMonth[key] || 0);
      const ganancia = round2(subtotal - costos);
      return {
        name: `${MONTH_NAMES[monthIdx]} ${yr.slice(-2)}`,
        ingresos: round2(val),
        subtotal,
        impuesto,
        costos,
        ganancia,
      };
    });

  // Top mechanic
  let topMechanic: any = null;
  let maxSales = 0;
  Object.values(mechanicStats).forEach((stat) => {
    if (stat.totalSales > maxSales) {
      maxSales = stat.totalSales;
      topMechanic = stat;
    }
  });

  const totalInvoices = filtered.length;
  // Ganancia neta real = subtotal de ventas (después de descuentos y sin incluir ITBIS) menos costo de mercancía
  const netProfit = round2(totalSubtotalNet - totalCost);
  const avgTicket = totalInvoices > 0 ? round2(totalRev / totalInvoices) : 0;

  const topCustomers = Object.values(customerStats)
    .sort((a, b) => b.totalSpent - a.totalSpent)
    .slice(0, 10);

  return {
    revenue: revenueArr,
    retention: [] as any[],
    financials: financialsArr,
    topProducts,
    topMechanic: topMechanic && topMechanic.totalSales > 0 ? topMechanic : null,
    mechanicSales: [] as any[],
    paymentMethods,
    topCustomers,
    metricsRaw: {
      invoices: totalInvoices,
      totalRevenue: totalRev,
      subtotalNet: totalSubtotalNet,
      totalTax,
      totalCost,
      netProfit,
      avgTicket,
      creditPending,
    },
    metrics: {
      invoices: totalInvoices.toString(),
      totalRevenue: `$${totalRev.toFixed(2)}`,
      avgTicket: `$${avgTicket.toFixed(2)}`,
      alerts: '0',
      netProfit: `$${netProfit.toFixed(2)}`,
    },
  };
};

export const useDashboardData = (companyId: string | null, filter: TimeFilter = '1 A') => {
  const [rawSales, setRawSales] = useState<any[]>([]);
  const [rawMechanics, setRawMechanics] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!companyId) return;
    const salesUnsub = subscribeToSales(companyId, (d) => {
      setRawSales(d);
      setLoading(false);
    });
    const mechUnsub = subscribeToMechanics(companyId, (d) => {
      setRawMechanics(d);
    });
    return () => {
      salesUnsub();
      mechUnsub();
    };
  }, [companyId]);

  const data = buildDashboard(rawSales, rawMechanics, filter);
  return { data, rawSales, loading };
};
