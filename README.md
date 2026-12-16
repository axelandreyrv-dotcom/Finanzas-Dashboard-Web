# Finanzas

App web de presupuesto personal para organizar tus ingresos, gastos reales, tarjetas de crédito, deudas, cuentas, ahorros y metas. Corre en local o en tu propia cuenta de Cloudflare Workers + D1, sin servicios de autenticación externos ni suscripciones.

Incluye un servidor MCP (`/mcp`) con 31 herramientas para consultar tu estado financiero o anotar movimientos desde Claude u otro cliente MCP.

![Vista del Resumen en Finanzas](docs/screenshots/resumen.png)

## Capturas

| Presupuesto | Deudas y tarjetas |
| :---: | :---: |
| ![Presupuesto](docs/screenshots/presupuesto.png) | ![Deudas y tarjetas](docs/screenshots/deudas.png) |

| Dinero y ahorros |
| :---: |
| ![Dinero y ahorros](docs/screenshots/ahorros.png) |

## Qué trae

- **Resumen:** balance mensual o quincenal, guía 50/30/20, gastado frente a lo presupuestado del mes, dinero actual (disponible hoy y ahorrado), patrimonio neto, colchón de emergencia y cuenta regresiva al próximo ingreso.
- **Multimoneda:** elige tu moneda principal en Perfil (`CRC`, `USD`, `EUR`, `MXN`, `COP`, `CLP`, `PEN` o `ARS`) y alterna con moneda secundaria desde la barra superior. Si usas colones (`CRC`), el tipo de cambio oficial del Banco Central se actualiza solo; en las demás monedas lo editas a mano.
- **Presupuesto:** perfiles de ingreso (asalariado, independiente o mixto), días de cobro del mes, ingresos variables basados en los últimos 3 meses completos, rubros de esenciales, ahorro del mes y lujos, y tipo de cambio automático del Banco Central de Costa Rica (con opción manual).
- **Gastos:** registro de gastos reales por rubro y mes, con comparación directa contra lo presupuestado.
- **Deudas y tarjetas:** préstamos y tarjetas de crédito bimoneda (`₡` y `$`), límite de crédito, crédito disponible, días de corte y pago límite, opción de pago de contado e historial de abonos con cálculo de intereses.
- **Dinero y ahorros:** cuentas separadas entre dinero disponible hoy y ahorro (solo el ahorro suma al colchón de emergencia), metas con fecha límite y bienes.
- **Perfil:** tema automático/claro/oscuro, color de acento, y exportación e importación de respaldos en JSON.
- **Servidor MCP (`/mcp`):** 31 herramientas (lectura, creación, edición, movimiento de gastos en lote y borrado) usando Streamable HTTP.

## Stack

- Frontend: React 19, Vite, Tailwind CSS 4, Motion, Lucide
- Backend: Cloudflare Workers, Hono, D1 (SQLite), Zod
- MCP: `@modelcontextprotocol/sdk` (Streamable HTTP, stateless)

## Correr en local

Requisitos: Node.js 20 o superior.

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Abre `http://localhost:5173`. La app arranca limpia, sin datos precargados.

## Pruebas y compilación

```bash
npm run typecheck
npm test
npm run build
```

## Desplegar en Cloudflare Workers + D1

1. Crea una base de datos D1 en tu cuenta de Cloudflare:
   ```bash
   npx wrangler d1 create finanzas-db
   ```
2. Copia el `database_id` que te devuelve Wrangler en `wrangler.jsonc` (puedes partir de `wrangler.example.jsonc`).
3. Aplica las migraciones en la base remota:
   ```bash
   npm run db:migrate:remote
   ```
4. Si quieres usar el servidor MCP en producción, guarda un token largo y aleatorio como secreto del Worker:
   ```bash
   openssl rand -base64 32
   npx wrangler secret put MCP_TOKEN
   ```
5. Despliega:
   ```bash
   npm run deploy
   ```

> Nota: esta edición open source corre en modo usuario único (sin login integrado). Si la despliegas en una URL pública de Cloudflare, protégela delante con Cloudflare Access o el mecanismo de acceso que prefieras.

## Conectar el servidor MCP

El endpoint vive en `/mcp` y espera el encabezado `Authorization: Bearer <MCP_TOKEN>` (en `localhost`, con `DEV_BYPASS_AUTH=true` en `.dev.vars`, funciona sin token).

Ejemplo para Claude Desktop usando `mcp-remote`:

```json
{
  "mcpServers": {
    "finanzas": {
      "command": "npx",
      "args": [
        "mcp-remote",
        "https://tu-worker.workers.dev/mcp",
        "--header",
        "Authorization: Bearer TU_MCP_TOKEN"
      ]
    }
  }
}
```

Las herramientas de lectura llevan `readOnlyHint: true` y las de borrado `destructiveHint: true`. `/mcp` limita el cuerpo a 32 KB y rechaza lotes JSON-RPC.

## Licencia

[MIT](LICENSE)
