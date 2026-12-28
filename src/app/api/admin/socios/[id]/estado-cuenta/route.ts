import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import {
  getEstadoCuenta,
  estadoCuentaHtmlDoc,
  estadoCuentaTextoWhatsApp,
  filasTablaHtml,
} from "@/lib/estadoCuenta";
import { sendEstadoCuenta } from "@/lib/email";

// GET → estado de cuenta.
//   (sin query)        → documento HTML listo para imprimir / guardar PDF
//   ?format=whatsapp   → JSON { telefono, texto } para abrir wa.me
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session || session.user.role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const ec = await getEstadoCuenta(id);
  if (!ec) return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });

  const format = req.nextUrl.searchParams.get("format");
  if (format === "whatsapp") {
    return NextResponse.json({ telefono: ec.telefono, texto: estadoCuentaTextoWhatsApp(ec) });
  }

  return new NextResponse(estadoCuentaHtmlDoc(ec), {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

// POST → envía el estado de cuenta por correo (al socio + CC a sus correos de cobranza).
export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session || session.user.role !== "admin") {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  const ec = await getEstadoCuenta(id);
  if (!ec) return NextResponse.json({ error: "Cliente no encontrado" }, { status: 404 });

  if (!ec.filas.length) {
    return NextResponse.json({ error: "Este cliente no tiene facturas pendientes." }, { status: 400 });
  }

  try {
    await sendEstadoCuenta(
      ec.emailCorporativo,
      {
        razonSocial: ec.razonSocial,
        ruc: ec.ruc,
        generadoEl: ec.generadoEl,
        filasHtml: filasTablaHtml(ec),
        totalAdeudado: ec.totalAdeudado,
        totalVencido: ec.totalVencido,
        totalPorVencer: ec.totalPorVencer,
      },
      ec.correosCobranza
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "No se pudo enviar el correo";
    return NextResponse.json({ error: msg }, { status: 500 });
  }

  return NextResponse.json({ ok: true, enviadoA: ec.emailCorporativo, cc: ec.correosCobranza });
}
