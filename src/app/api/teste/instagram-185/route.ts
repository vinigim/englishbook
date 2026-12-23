import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isAiConfigured } from "@/lib/ai/anthropic";
import { buscarInstagram } from "@/lib/ai/buscar-instagram";
import { tryCreateAdminClient } from "@/lib/supabase/admin";
import { extraFields, formatPhoneBR } from "@/app/derma-lux/leads-shared";
import { toInstagramHandle } from "@/lib/leads/instagram";
import type { Lead } from "@/app/derma-lux/leads-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * TESTE DA ISSUE 185 — NÃO FAZER MERGE.
 *
 * Compara Haiku 5.5 e Sonnet 5.5 na busca de Instagram, lead a lead, contra o
 * @ que o dono já escolheu. Vai ao ar só durante o teste e sai em seguida:
 * - responde 404 sem um token cujo SHA-256 está abaixo (o token fica fora do
 *   repositório);
 * - responde 404 depois de VALIDO_ATE, mesmo que alguém esqueça de tirar.
 *
 * Não grava nada no banco e não manda mensagem a ninguém. A saída não traz
 * nome, telefone nem @: só se o modelo acertou, contagens e custo.
 */
const TOKEN_SHA256 = "ce70b7bf198b98fdd2383e7c108489bdafc2560e377e19d9a47ffe3f84480016";

/** Trava de segurança: depois disto a rota não responde mais. */
const VALIDO_ATE = Date.parse("2026-12-24T03:00:00Z");

const MODELOS = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
} as const;

const querySchema = z.object({
  t: z.string().min(1).max(200),
  lead: z.string().uuid().optional(),
  modelo: z.enum(["haiku", "sonnet"]).optional(),
  check: z.literal("1").optional(),
});

function tokenOk(t: string): boolean {
  const a = Buffer.from(createHash("sha256").update(t).digest("hex"));
  const b = Buffer.from(TOKEN_SHA256);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(request: NextRequest) {
  if (Date.now() > VALIDO_ATE) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const parsed = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success || !tokenOk(parsed.data.t)) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const adm = tryCreateAdminClient();
  if (parsed.data.check) {
    return NextResponse.json({ ai: isAiConfigured(), admin: adm.ok });
  }

  const { lead: leadId, modelo } = parsed.data;
  if (!leadId || !modelo) {
    return NextResponse.json({ error: "missing_params" }, { status: 400 });
  }
  if (!isAiConfigured()) {
    return NextResponse.json({ error: "ai_not_configured" }, { status: 500 });
  }
  if (!adm.ok) {
    return NextResponse.json({ error: "admin_not_configured" }, { status: 500 });
  }

  const { data, error } = await adm.admin
    .from("wa_leads")
    .select(
      "sheet_name, display_name, clinic_name, specialty, city, uf, phone_e164, extra, instagram, instagram_escolhido_em",
    )
    .eq("id", leadId)
    .maybeSingle();
  if (error) return NextResponse.json({ error: "db_error" }, { status: 500 });
  if (!data) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const lead = data as Pick<
    Lead,
    "sheet_name" | "display_name" | "clinic_name" | "specialty" | "city" | "uf" | "phone_e164" | "extra" | "instagram"
  > & { instagram_escolhido_em: string | null };

  // Mesma montagem da rota da ficha (api/leads/[id]/buscar-instagram).
  const nomes = [lead.sheet_name, lead.display_name]
    .map((n) => n?.trim())
    .filter((n): n is string => Boolean(n && /\p{L}/u.test(n)));
  const extras = extraFields(lead.extra)
    .filter(([k, v]) => v.length <= 80 && !/instagram|insta|^ig$/i.test(k))
    .slice(0, 6);
  const crms = [
    ...new Set(
      [lead.sheet_name ?? "", ...extraFields(lead.extra).map(([, v]) => v)].flatMap((v) =>
        [...v.matchAll(/CRM[\s-]*(?:[A-Z]{2})?[\s:.-]*(\d{4,7})/gi)].map((m) => m[1]),
      ),
    ),
  ].slice(0, 4);

  const gabarito = lead.instagram_escolhido_em ? toInstagramHandle(lead.instagram) : null;

  const inicio = Date.now();
  try {
    const r = await buscarInstagram(
      {
        nomes: [...new Set(nomes)],
        clinica: lead.clinic_name,
        especialidade: lead.specialty,
        cidade: lead.city,
        uf: lead.uf,
        telefone: lead.phone_e164 ? formatPhoneBR(lead.phone_e164) : null,
        extras,
        crms,
        excluir: [],
      },
      MODELOS[modelo],
    );
    const handles = r.candidatos.map((c) => toInstagramHandle(c.handle));
    return NextResponse.json({
      modelo: MODELOS[modelo],
      temGabarito: Boolean(gabarito),
      acertouPrimeiro: gabarito ? handles[0] === gabarito : null,
      gabaritoNaLista: gabarito ? handles.includes(gabarito) : null,
      candidatos: r.candidatos.length,
      confiancaPrimeiro: r.candidatos[0]?.confianca ?? null,
      pesquisas: r.pesquisas,
      custoUsd: r.custoUsd,
      tokens: r.tokens,
      segundos: Math.round((Date.now() - inicio) / 1000),
    });
  } catch (e) {
    return NextResponse.json(
      { error: "busca_falhou", message: e instanceof Error ? e.message.slice(0, 200) : "erro" },
      { status: 500 },
    );
  }
}
