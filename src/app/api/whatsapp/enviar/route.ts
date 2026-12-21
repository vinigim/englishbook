import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { LIMITE_WHATSAPP_NOVOS } from "@/app/derma-lux/fila-do-dia";
import {
  contarPrimeirosContatosHoje,
  ehNumeroDeTeste,
  enviarWhatsApp,
  lerConfigDeEnvio,
  telefoneDeEnvio,
} from "@/lib/whatsapp/envio";
import { identificarSolicitante, origemDoPedido } from "@/lib/whatsapp/envio-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Envio de WhatsApp pelo servidor (Evolution). Quem envia é o servidor: depois
 * do toque, a tela pode fechar.
 *
 * GET  ?leadId=…  o que a tela precisa antes de enviar: envios recentes do
 *                 lead, se é primeiro contato, contador do dia, liberação.
 * POST            { leadId, texto, origem? } ou, para teste sem lead,
 *                 { telefone, texto }. A resposta diz o que aconteceu:
 *                 enviado, ja_enviado (com o registro original),
 *                 pendente_bloqueado, limite, bloqueado ou erro.
 */

const UUID = z.string().uuid();

const corpoSchema = z
  .object({
    leadId: UUID.nullish(),
    telefone: z.string().max(30).nullish(),
    texto: z.string().min(1).max(4000),
    origem: z.enum(["manual", "muse", "rotina"]).optional(),
  })
  .refine((c) => Boolean(c.leadId) || Boolean(c.telefone), {
    message: "Informe o lead ou o número de teste.",
  });

export async function POST(request: NextRequest) {
  const quem = await identificarSolicitante(request, { aceitaToken: true });
  if (!quem.ok) {
    return NextResponse.json({ error: quem.status === 401 ? "unauthorized" : "forbidden" }, { status: quem.status });
  }

  let corpo: z.infer<typeof corpoSchema>;
  try {
    const r = corpoSchema.safeParse(await request.json());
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

  const adminResult = tryCreateAdminClient();
  if (!adminResult.ok) {
    return NextResponse.json({ error: "admin_not_configured", message: adminResult.message }, { status: 500 });
  }

  try {
    const r = await enviarWhatsApp(adminResult.admin, {
      leadId: corpo.leadId ?? null,
      telefone: corpo.leadId ? null : (corpo.telefone ?? null),
      texto: corpo.texto,
      origem: origemDoPedido(quem, corpo.origem),
      userId: quem.userId,
    });
    // O texto já está com quem pediu; a resposta devolve o registro sem ele.
    if ("envio" in r && r.envio) {
      const { texto: _t, chave: _c, ...envio } = r.envio;
      return NextResponse.json({ ...r, envio });
    }
    return NextResponse.json(r);
  } catch (err) {
    console.error("[wa-envio] falha inesperada:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { resultado: "erro", envio: null, mensagem: "Falha inesperada no servidor. Nada foi confirmado: confira a conversa antes de tentar de novo." },
      { status: 500 },
    );
  }
}

export async function GET(request: NextRequest) {
  const quem = await identificarSolicitante(request, { aceitaToken: true });
  if (!quem.ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: quem.status });
  }
  const leadId = request.nextUrl.searchParams.get("leadId");
  if (leadId && !UUID.safeParse(leadId).success) {
    return NextResponse.json({ error: "invalid_lead" }, { status: 400 });
  }

  const adminResult = tryCreateAdminClient();
  if (!adminResult.ok) {
    return NextResponse.json({ error: "admin_not_configured", message: adminResult.message }, { status: 500 });
  }
  const admin = adminResult.admin;

  const config = await lerConfigDeEnvio(admin);
  if (!config) {
    return NextResponse.json({ instalado: false });
  }

  const [usados, envios, mensagens, lead] = await Promise.all([
    contarPrimeirosContatosHoje(admin),
    leadId
      ? admin
          .from("wa_envios")
          .select(
            "id, lead_id, tipo, origem, status, status_evolution, provider_message_id, erro, criado_em, enviado_em, status_em, liberado_em, liberado_motivo, texto",
          )
          .eq("lead_id", leadId)
          .order("criado_em", { ascending: false })
          .limit(10)
      : Promise.resolve({ data: [] }),
    leadId
      ? admin
          .from("wa_messages")
          .select("id", { count: "exact", head: true })
          .eq("lead_id", leadId)
      : Promise.resolve({ count: 0 }),
    leadId
      ? admin.from("wa_leads").select("contato_fora_em, phone_e164").eq("id", leadId).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const telefone = telefoneDeEnvio(lead.data?.phone_e164 as string | null | undefined);
  const ehTeste = Boolean(telefone && ehNumeroDeTeste(config, telefone));

  return NextResponse.json({
    instalado: true,
    liberado: config.liberado,
    ehTeste,
    primeiroContato: Boolean(leadId) && !ehTeste && (mensagens.count ?? 0) === 0 && !lead.data?.contato_fora_em,
    primeirosHoje: { usados, limite: LIMITE_WHATSAPP_NOVOS },
    envios: envios.data ?? [],
  });
}
