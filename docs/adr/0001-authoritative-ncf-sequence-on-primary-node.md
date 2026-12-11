# Secuencia fiscal NCF autoritativa en la PC Principal

Las secuencias de **Comprobante Fiscal** (`B01` Crédito Fiscal y `B02` Consumo Final) viven en la tabla `meta` de SQLite WAL en la PC Principal y se asignan de forma atómica (localmente en la PC Principal o vía endpoint HTTP LAN desde cajas secundarias), migrando una sola vez desde `localStorage['schopy_store_settings']`. Si una caja secundaria pierde conexión LAN con la PC Principal, se bloquea emitir **Comprobante Fiscal** (`B01`/`B02`) en lugar de generar un número local susceptible de duplicarse ante la DGII; los **Recibo Simple** no fiscales no requieren secuencia NCF.

## Considered Options

- **Contador por navegador en `localStorage`** (enfoque anterior): más simple sin red, pero dos cajas en LAN emitían secuencias `B01`/`B02` repetidas y cualquier guardado en `Settings.tsx` podía pisar contadores avanzados.
- **Rangos manuales divididos por terminal**: evita colisión en LAN, pero añade carga administrativa y riesgo de error humano al renovar secuencias DGII.

## Consequences

- `Settings.tsx` debe leer y modificar `ncfConsumoSequence` / `ncfCreditoSequence` exclusivamente a través del adapter de secuencia NCF y solo cuando el usuario cambie esos campos de forma explícita.
- Las cajas secundarias necesitan conectividad LAN activa con la PC Principal para emitir `B01`/`B02`.

