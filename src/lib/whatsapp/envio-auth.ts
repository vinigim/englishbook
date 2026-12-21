import { timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import type { OrigemEnvio } from "./envio-tipos";

/**
 * Quem está pedindo o envio.
 *
 *  - Pela tela: a sessão do Supabase, e o usuário precisa estar na lux_staff
 *    (o projeto do Supabase é compartilhado com contas antigas do EnglishBook).
 *  - Sem tela (a Muse ou uma rotina chamando direto): o cabeçalho
 *    `Authorization: Bearer <RADAR_ENVIO_TOKEN>`. Sem a variável configurada
 *    na Vercel, esse caminho fica desligado.
 */
export type Solicitante =
  | { ok: true; via: "sessao"; userId: string }
  | { ok: true; via: "token"; userId: null }
  | { ok: false; status: 401 | 403 };

function tokenConfere(recebido: string, esperado: string): boolean {
  if (!recebido || !esperado) return false;
  const a = Buffer.from(recebido, "utf8");
  const b = Buffer.from(esperado, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function identificarSolicitante(
  request: NextRequest,
  opts: { aceitaToken: boolean },
): Promise<Solicitante> {
  const cabecalho = request.headers.get("authorization") ?? "";
  if (cabecalho.toLowerCase().startsWith("bearer ")) {
    if (!opts.aceitaToken) return { ok: false, status: 403 };
    const esperado = process.env.RADAR_ENVIO_TOKEN ?? "";
    return tokenConfere(cabecalho.slice(7).trim(), esperado)
      ? { ok: true, via: "token", userId: null }
      : { ok: false, status: 401 };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, status: 401 };
  const { data: staff } = await supabase
    .from("lux_staff")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (!staff) return { ok: false, status: 403 };
  return { ok: true, via: "sessao", userId: user.id };
}

/**
 * A origem que vai para o registro. Pela tela, "manual" ou "muse" (a Muse usa
 * o mesmo login do dono e se identifica no pedido). Pelo token, "muse" ou
 * "rotina" — nunca "manual", que significa uma pessoa na tela.
 */
export function origemDoPedido(s: Solicitante & { ok: true }, pedida: unknown): OrigemEnvio {
  if (s.via === "token") return pedida === "muse" ? "muse" : "rotina";
  return pedida === "muse" ? "muse" : "manual";
}
