import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { lerConsulta } from "@/lib/laser/consultas";
import { entradaSchema, realizadoSchema } from "@/lib/laser/schema";
import { INDICACOES, REGIOES, normalizarEntrada } from "@/lib/laser/tipos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Atualiza uma consulta já feita: a locação ligada, os parâmetros que o
 * médico de fato usou e/ou a região e a indicação do caso. Não chama a IA e
 * não cria linha nova.
 *
 * Campo ausente no corpo = não mexe; `null` = apaga.
 *
 * Região e indicação corrigem o registro (ex.: ficou "Face total" porque o
 * formulário abre com ela). A recomendação gravada continua a mesma, e o
 * content_hash também: ele descreve o caso que a IA respondeu, então um caso
 * igual ao original ainda pode reaproveitar essa resposta.
 */
const bodySchema = z
  .object({
    rentalId: z.string().uuid().nullable().optional(),
    realizado: realizadoSchema.nullable().optional(),
    indicacao: z.enum(INDICACOES, { message: "Indicação inválida." }).optional(),
    regiao: z.enum(REGIOES, { message: "Região inválida." }).optional(),
  })
  .refine(
    (b) =>
      b.rentalId !== undefined ||
      b.realizado !== undefined ||
      b.indicacao !== undefined ||
      b.regiao !== undefined,
    { message: "Nada para atualizar." },
  );

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: "invalid_id" }, { status: 400 });
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_body" }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_body", message: parsed.error.issues[0]?.message },
      { status: 400 },
    );
  }

  const mudancas: Record<string, unknown> = {};
  if (parsed.data.rentalId !== undefined) mudancas.rental_id = parsed.data.rentalId;
  if (parsed.data.realizado !== undefined) {
    mudancas.parametros_realizados = parsed.data.realizado
      ? { ...parsed.data.realizado, registradoEm: new Date().toISOString() }
      : null;
  }

  const { indicacao, regiao } = parsed.data;
  if (indicacao !== undefined || regiao !== undefined) {
    const atual = await supabase.from("laser_consultas").select("entrada").eq("id", id).maybeSingle();
    if (atual.error) {
      console.error("[laser-consulta] falha ao ler a entrada", atual.error.message);
      return NextResponse.json({ error: "db_error" }, { status: 500 });
    }
    if (!atual.data) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    const entrada = entradaSchema.safeParse(atual.data.entrada);
    if (!entrada.success) {
      return NextResponse.json(
        { error: "invalid_entry", message: "O caso gravado não abre; não dá para editar." },
        { status: 422 },
      );
    }
    // Normalizar zera o que deixou de valer (ex.: grau de outra escala).
    mudancas.entrada = normalizarEntrada({
      ...entrada.data,
      ...(indicacao !== undefined ? { indicacao } : {}),
      ...(regiao !== undefined ? { regiao } : {}),
    });
  }

  // Pelo cliente do usuário: a RLS (lux_staff) decide se ele pode editar.
  const { data, error } = await supabase
    .from("laser_consultas")
    .update(mudancas)
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error) {
    console.error("[laser-consulta] falha ao atualizar", error.message);
    const faltaMigracao = /rental_id|parametros_realizados/.test(error.message);
    return NextResponse.json(
      {
        error: faltaMigracao ? "migration_missing" : "db_error",
        message: faltaMigracao
          ? "Rode a migração 0022_laser_consulta_locacao.sql no Supabase."
          : undefined,
      },
      { status: 500 },
    );
  }
  if (!data) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const consulta = await lerConsulta(supabase, id);
  return NextResponse.json({ consulta });
}
