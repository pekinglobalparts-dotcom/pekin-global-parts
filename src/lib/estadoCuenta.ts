import { prisma } from "@/lib/prisma";
import { marcarFacturasVencidas } from "@/lib/facturas";

// ───────────────────────── Tipos ─────────────────────────
export interface EstadoCuentaFila {
  ocNumero: string;        // N° de Orden de Compra (del pedido)
  numeroFactura: string;   // N° real si existe, si no el interno
  fechaCompra: string;     // dd/mm/aaaa (emisión)
  fechaVencimiento: string;// dd/mm/aaaa
  diasVencido: number;     // > 0 si ya venció, 0 si aún no
  vencida: boolean;
  monto: number;
}

export interface EstadoCuenta {
  razonSocial: string;
  ruc: string;
  direccion: string;
  emailCorporativo: string;
  telefono: string;        // teléfono del socio (para WhatsApp)
  generadoEl: string;      // dd/mm/aaaa hh:mm
  filas: EstadoCuentaFila[];
  totalAdeudado: number;
  totalVencido: number;
  totalPorVencer: number;
  correosCobranza: string[];
}

const money = (n: number) => `S/ ${Number(n).toFixed(2)}`;
const fFecha = (d: Date) => new Date(d).toLocaleDateString("es-PE", { day: "2-digit", month: "2-digit", year: "numeric" });

// ─────────────────── Datos del estado de cuenta ───────────────────
export async function getEstadoCuenta(socioId: string): Promise<EstadoCuenta | null> {
  // Primero refrescamos qué facturas ya vencieron, para que los días sean exactos.
  await marcarFacturasVencidas();

  const socio = await prisma.socio.findUnique({
    where: { id: socioId },
    select: {
      razonSocial: true, ruc: true, direccion: true,
      emailCorporativo: true, correosCobranza: true, telefono: true,
    },
  });
  if (!socio) return null;

  const facturas = await prisma.factura.findMany({
    where: { socioId, status: { in: ["PENDIENTE", "VENCIDA"] } },
    include: { pedido: { select: { ocNumero: true, numero: true } } },
    orderBy: { fechaVencimiento: "asc" },
  });

  const hoy = new Date();
  const MS_DIA = 1000 * 60 * 60 * 24;

  let totalAdeudado = 0, totalVencido = 0, totalPorVencer = 0;
  const filas: EstadoCuentaFila[] = facturas.map((f) => {
    const venc = new Date(f.fechaVencimiento);
    const vencida = venc < hoy;
    const diasVencido = vencida ? Math.floor((hoy.getTime() - venc.getTime()) / MS_DIA) : 0;
    const monto = Number(f.total);
    totalAdeudado += monto;
    if (vencida) totalVencido += monto; else totalPorVencer += monto;
    return {
      ocNumero: f.pedido?.ocNumero || f.pedido?.numero || "—",
      numeroFactura: f.numeroReal || f.numero,
      fechaCompra: fFecha(f.createdAt),
      fechaVencimiento: fFecha(venc),
      diasVencido,
      vencida,
      monto,
    };
  });

  const generadoEl = new Date().toLocaleString("es-PE", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  });

  const correosCobranza = (socio.correosCobranza || "")
    .split(/[,;\s]+/).map((s) => s.trim())
    .filter((s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s));

  return {
    razonSocial: socio.razonSocial,
    ruc: socio.ruc,
    direccion: socio.direccion || "—",
    emailCorporativo: socio.emailCorporativo,
    telefono: socio.telefono || "",
    generadoEl,
    filas,
    totalAdeudado,
    totalVencido,
    totalPorVencer,
    correosCobranza,
  };
}

// ─────────── Texto para enviar por WhatsApp ───────────
// Usa *negritas* de WhatsApp. Pensado para presionar al área de finanzas del cliente.
export function estadoCuentaTextoWhatsApp(ec: EstadoCuenta): string {
  const L: string[] = [];
  L.push(`*ESTADO DE CUENTA — Pekín Global Parts*`);
  L.push(`Cliente: ${ec.razonSocial}`);
  L.push(`RUC: ${ec.ruc}`);
  L.push(`Generado: ${ec.generadoEl}`);
  L.push("");
  L.push(`*Total adeudado: ${money(ec.totalAdeudado)}*`);
  if (ec.totalVencido > 0) L.push(`🔴 Vencido: ${money(ec.totalVencido)}`);
  if (ec.totalPorVencer > 0) L.push(`🟢 Por vencer: ${money(ec.totalPorVencer)}`);
  L.push("");
  if (ec.filas.length) {
    L.push(`*Detalle de facturas pendientes:*`);
    ec.filas.forEach((f, i) => {
      const estado = f.vencida ? `⚠️ Vencida ${f.diasVencido} día${f.diasVencido === 1 ? "" : "s"}` : "Por vencer";
      L.push(`${i + 1}) O.C. ${f.ocNumero} · Fact. ${f.numeroFactura}`);
      L.push(`    Vence ${f.fechaVencimiento} · ${estado} · ${money(f.monto)}`);
    });
  } else {
    L.push("Sin facturas pendientes. ¡Cuenta al día!");
  }
  L.push("");
  L.push(`*Datos para el pago — BCP Cta. Cte. Soles*`);
  L.push(`N° 191-6917997-055`);
  L.push(`CCI: 002-191006917-99705-558`);
  L.push(`A nombre de Pekín Global Parts S.A.C.`);
  L.push("");
  L.push(`Agradeceremos regularizar el pago y responder con el comprobante. ¡Gracias por su preferencia!`);
  return L.join("\n");
}

// ─────────── Filas de la tabla (reutilizable en PDF y correo) ───────────
export function filasTablaHtml(ec: EstadoCuenta): string {
  if (!ec.filas.length) {
    return `<tr><td colspan="6" style="padding:18px;text-align:center;color:#64748b;font-size:14px;">Sin facturas pendientes. ¡Cuenta al día! 🎉</td></tr>`;
  }
  return ec.filas.map((f) => {
    const estado = f.vencida
      ? `<span style="color:#b91c1c;font-weight:700;">Vencida ${f.diasVencido} día${f.diasVencido === 1 ? "" : "s"}</span>`
      : `<span style="color:#15803d;font-weight:600;">Por vencer</span>`;
    const bg = f.vencida ? "background:#fef2f2;" : "";
    return `<tr style="${bg}border-bottom:1px solid #e2e8f0;">
      <td style="padding:10px 12px;font-size:13px;color:#1e293b;">${f.ocNumero}</td>
      <td style="padding:10px 12px;font-size:13px;color:#1e293b;font-weight:600;">${f.numeroFactura}</td>
      <td style="padding:10px 12px;font-size:13px;color:#475569;">${f.fechaCompra}</td>
      <td style="padding:10px 12px;font-size:13px;color:#475569;">${f.fechaVencimiento}</td>
      <td style="padding:10px 12px;font-size:13px;text-align:center;">${estado}</td>
      <td style="padding:10px 12px;font-size:13px;color:#0f1f3d;font-weight:700;text-align:right;white-space:nowrap;">${money(f.monto)}</td>
    </tr>`;
  }).join("");
}

// ─────────────── Documento HTML completo (para ver / imprimir a PDF) ───────────────
export function estadoCuentaHtmlDoc(ec: EstadoCuenta): string {
  const filas = filasTablaHtml(ec);
  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Estado de cuenta — ${ec.razonSocial}</title>
<style>
  @media print { .no-print{display:none!important;} body{background:white!important;} }
  body{margin:0;background:#f1f5f9;font-family:'Segoe UI',Arial,sans-serif;color:#1e293b;}
  .hoja{max-width:820px;margin:24px auto;background:white;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08);}
  .btnbar{max-width:820px;margin:16px auto 0;text-align:right;}
  .btn{display:inline-block;background:#0f1f3d;color:white;padding:11px 22px;border:none;border-radius:8px;font-weight:700;font-size:14px;cursor:pointer;text-decoration:none;}
  table.det{width:100%;border-collapse:collapse;}
  table.det thead th{background:#0f1f3d;color:#cbd5e1;font-size:11px;text-transform:uppercase;letter-spacing:.5px;padding:10px 12px;text-align:left;}
  table.det thead th:last-child{text-align:right;}
</style></head>
<body>
  <div class="btnbar no-print"><button class="btn" onclick="window.print()">🖨️ Imprimir / Guardar PDF</button></div>
  <div class="hoja">
    <!-- Encabezado -->
    <div style="background:#0f1f3d;padding:28px 40px;display:flex;justify-content:space-between;align-items:flex-start;">
      <div>
        <div style="display:flex;align-items:center;gap:10px;">
          <div style="background:#dc2626;width:40px;height:40px;border-radius:8px;text-align:center;line-height:40px;color:white;font-weight:900;">PK</div>
          <div><div style="color:white;font-size:20px;font-weight:900;letter-spacing:-.5px;">PEKÍN GLOBAL PARTS</div>
          <div style="color:#93c5fd;font-size:10px;letter-spacing:2px;text-transform:uppercase;">Tu aliado en movimiento</div></div>
        </div>
      </div>
      <div style="text-align:right;color:#cbd5e1;font-size:12px;">
        <div style="color:white;font-size:18px;font-weight:800;letter-spacing:1px;">ESTADO DE CUENTA</div>
        <div style="margin-top:4px;">Generado: ${ec.generadoEl}</div>
      </div>
    </div>

    <!-- Datos del cliente -->
    <div style="padding:24px 40px;border-bottom:1px solid #e2e8f0;">
      <div style="color:#64748b;font-size:12px;text-transform:uppercase;letter-spacing:.5px;margin-bottom:4px;">Cliente</div>
      <div style="font-size:18px;font-weight:800;color:#0f1f3d;">${ec.razonSocial}</div>
      <div style="color:#475569;font-size:13px;margin-top:4px;">RUC: ${ec.ruc} &nbsp;·&nbsp; ${ec.direccion}</div>
    </div>

    <!-- Resumen -->
    <div style="padding:20px 40px;display:flex;gap:14px;flex-wrap:wrap;">
      <div style="flex:1;min-width:150px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:14px 16px;">
        <div style="color:#64748b;font-size:12px;">Total adeudado</div>
        <div style="color:#0f1f3d;font-size:22px;font-weight:900;">${money(ec.totalAdeudado)}</div>
      </div>
      <div style="flex:1;min-width:150px;background:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:14px 16px;">
        <div style="color:#b91c1c;font-size:12px;">Vencido</div>
        <div style="color:#b91c1c;font-size:22px;font-weight:900;">${money(ec.totalVencido)}</div>
      </div>
      <div style="flex:1;min-width:150px;background:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:14px 16px;">
        <div style="color:#15803d;font-size:12px;">Por vencer</div>
        <div style="color:#15803d;font-size:22px;font-weight:900;">${money(ec.totalPorVencer)}</div>
      </div>
    </div>

    <!-- Detalle -->
    <div style="padding:0 40px 8px;">
      <table class="det">
        <thead><tr>
          <th>N° O.C.</th><th>N° Factura</th><th>F. compra</th><th>F. vencimiento</th>
          <th style="text-align:center;">Estado</th><th>Monto</th>
        </tr></thead>
        <tbody>${filas}</tbody>
        <tfoot><tr>
          <td colspan="5" style="padding:14px 12px;text-align:right;font-weight:700;color:#0f1f3d;border-top:2px solid #0f1f3d;">TOTAL ADEUDADO</td>
          <td style="padding:14px 12px;text-align:right;font-weight:900;color:#0f1f3d;font-size:16px;border-top:2px solid #0f1f3d;white-space:nowrap;">${money(ec.totalAdeudado)}</td>
        </tr></tfoot>
      </table>
    </div>

    <!-- Datos de pago -->
    <div style="padding:16px 40px 8px;">
      <div style="background:#0f1f3d;border-radius:10px;padding:16px 18px;color:#e2e8f0;font-size:13px;line-height:1.7;">
        <strong style="color:white;">Datos para el pago — BCP Cuenta Corriente Soles</strong><br>
        N° 191-6917997-055 &nbsp;·&nbsp; CCI: 002-191006917-99705-558<br>
        A nombre de <strong style="color:white;">Pekín Global Parts S.A.C.</strong>
      </div>
    </div>

    <!-- Pie -->
    <div style="padding:16px 40px 28px;color:#94a3b8;font-size:12px;">
      Agradecemos regularizar los montos pendientes. Ante cualquier consulta, escríbanos a
      <a href="mailto:cobranzas@pekinglobalparts.com" style="color:#0f1f3d;">cobranzas@pekinglobalparts.com</a>
      o al WhatsApp +51 907 749 469. &nbsp;Pekín Global Parts S.A.C. · Lima, Perú.
    </div>
  </div>
  <div style="height:24px;"></div>
</body></html>`;
}
