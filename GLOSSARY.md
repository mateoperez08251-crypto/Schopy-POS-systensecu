# Schopy POS

Sistema de punto de venta, inventario, cuentas por cobrar y operación de tienda para negocios minoristas, repuestos y talleres.

## Language

**Venta**:
Operación comercial completada que registra los artículos o servicios cobrados, sus totales, impuestos, condición de pago y referencia única.
_Avoid_: Transacción, orden, factura (como sinónimo del registro)

**Comprobante Fiscal**:
Secuencia fiscal DGII opcional asignada a una **Venta** al momento del cobro: **B01** (Crédito Fiscal, requiere RNC o cédula del cliente) o **B02** (Consumo Final).
_Avoid_: Crédito (a secas), factura fiscal

**Recibo Simple**:
Documento de respaldo no fiscal emitido para una **Venta** que no lleva **Comprobante Fiscal**.
_Avoid_: Ticket fiscal

**Venta a Crédito**:
**Venta** cuya condición de pago es diferida (total o parcialmente con abono inicial), generando un saldo pendiente en Cuentas por Cobrar independientemente de si lleva **Comprobante Fiscal** o **Recibo Simple**.
_Avoid_: Crédito fiscal, fiado

