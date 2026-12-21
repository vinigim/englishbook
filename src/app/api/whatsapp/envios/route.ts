import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { LIMITE_WHATSAPP_NOVOS } from "@/app/derma-lux/fila-do-dia";
import {
  atualizarStatusDosEnvios,
  contarPrimeirosContatosHoje,
  lerConfigDeEnvio,
  liberarEnvio,
  registrarLog,
  telefoneDeEnvio,
} from "@/lib/whatsapp/envio";
import { identificarSolicitante } from "@/lib/whatsapp/envio-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Painel dos envios pelo servidor.
 *
 * GET   configuração, contador do dia, últimos envios e o registro de
 *       auditoria (tela /derma-lux/leads/envios).
 * POST  { acao: "status", leadId? }      confere os tiques na Evolution (só lê)
 *       { acao: "liberar", envioId, motivo } libera reenvio de um envio sem
 *                                        confirmação, depois de conferir
 *       { acao: "config", liberado?, numerosTeste? }  só pela tela, com login
 */

const acaoSchema = z.discriminatedUnion("acao", [
  z.object({ acao: z.literal("status"), leadId: z.string().uuid().nullish() }),
  z.object({
    acao: z.literal("liberar"),
    envioId: z.string().uuid(),
    motivo: z.string().trim().min(3).max(300),
  }),
  z.object({
    acao: z.literal("config"),
    liberado: z.boolean().optional(),
    numerosTeste: z.array(z.string().max(30)).max(5).optional(),
  }),
]);

export async function POST(request: NextRequest) {
  let corpo: z.infer<typeof acaoSchema>;
  try {
    const r = acaoSchema.safeParse(await request.json());
    if (!r.success) {
      return NextResponse.json(
        { error: "invalid_body", message: r.error.issues[0]?.message ?? "Pedido inválido." },
        { status: 400 },
      );
    }
    corpo = r.data;
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }

  // Liberar e configurar exigem uma pessoa logada; conferir status (só
  // leitura) também aceita o token da Muse/rotina.
  const quem = await identificarSolicitante(request, { aceitaToken: corpo.acao === "status" });
  if (!quem.ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: quem.status });
  }

  const adminResult = tryCreateAdminClient();
  if (!adminResult.ok) {
    return NextResponse.json({ error: "admin_not_configured", message: adminResult.message }, { status: 500 });
  }
  const admin = adminResult.admin;

  if (corpo.acao === "status") {
    try {
      const r = await atualizarStatusDosEnvios(admin, { leadId: corpo.leadId ?? null });
      return NextResponse.json({ ok: true, ...r });
    } catch (err) {
      return NextResponse.json(
        { ok: false, error: err instanceof Error ? err.message.slice(0, 300) : "Falha ao conferir." },
        { status: 502 },
      );
    }
  }

  if (corpo.acao === "liberar") {
    const r = await liberarEnvio(admin, corpo.envioId, corpo.motivo, quem.userId);
    return NextResponse.json(r, { status: r.ok ? 200 : 400 });
  }

  // config
  const mudancas: Record<string, unknown> = {
    atualizado_em: new Date().toISOString(),
    atualizado_por: quem.userId,
  };
  const descricao: string[] = [];
  if (corpo.liberado !== undefined) {
    mudancas.liberado = corpo.liberado;
    descricao.push(corpo.liberado ? "envio a leads LIBERADO" : "envio a leads BLOQUEADO");
  }
  if (corpo.numerosTeste !== undefined) {
    const numeros = corpo.numerosTeste.map(telefoneDeEnvio);
    if (numeros.some((n) => !n)) {
      return NextResponse.json({ ok: false, error: "Número de teste inválido." }, { status: 400 });
    }
    mudancas.numeros_teste = numeros;
    // No registro, só o final de cada número.
    descricao.push(`números de teste: ${numeros.map((n) => `…${n!.slice(-4)}`).join(", ") || "nenhum"}`);
  }
  const { error } = await admin.from("wa_envio_config").update(mudancas).eq("id", true);
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  await registrarLog(admin, {
    evento: "config",
    motivo: descricao.join("; "),
    origem: "manual",
    userId: quem.userId,
  });
  return NextResponse.json({ ok: true });
}

export async function GET(request: NextRequest) {
  const quem = await identificarSolicitante(request, { aceitaToken: false });
  if (!quem.ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: quem.status });
  }
  const adminResult = tryCreateAdminClient();
  if (!adminResult.ok) {
    return NextResponse.json({ error: "admin_not_configured", message: adminResult.message }, { status: 500 });
  }
  const admin = adminResult.admin;

  const config = await lerConfigDeEnvio(admin);
  if (!config) return NextResponse.json({ instalado: false });

  const [usados, envios, log] = await Promise.all([
    contarPrimeirosContatosHoje(admin),
    admin
      .from("wa_envios")
      .select(
        "id, lead_id, telefone, tipo, origem, status, status_evolution, erro, criado_em, enviado_em, status_em, liberado_em, liberado_motivo, wa_leads(sheet_name, display_name)",
      )
      .order("criado_em", { ascending: false })
      .limit(50),
    admin
      .from("wa_envios_log")
      .select("id, envio_id, lead_id, evento, motivo, origem, criado_em, wa_leads(sheet_name, display_name)")
      .order("criado_em", { ascending: false })
      .limit(100),
  ]);

  return NextResponse.json({
    instalado: true,
    liberado: config.liberado,
    numerosTeste: config.numerosTeste,
    primeirosHoje: { usados, limite: LIMITE_WHATSAPP_NOVOS },
    envios: envios.data ?? [],
    log: log.data ?? [],
    erro: envios.error?.message ?? log.error?.message ?? null,
  });
}
