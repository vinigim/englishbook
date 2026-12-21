import type { SupabaseClient } from "@supabase/supabase-js";
import type { FilaDoDia, ItemFila, Secao } from "@/app/derma-lux/fila-do-dia";

const LOTE_IDS = 150;

/**
 * Validação da Fila do dia: todo item tem que apontar para um lead que existe.
 *
 * A fila grava só ids (0032). O nome que aparece na tela vem do lead, ao vivo.
 * Se um id não resolver, a tela não tem de onde tirar nome — e a regra do dono
 * (21/12) é que isso nunca vire outro nome: a montagem aborta antes de gravar,
 * e a tela mostra erro explícito com o id.
 *
 * Funções puras, sem banco: o servidor busca os ids existentes e passa aqui.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ItemComSecao = { secao: Secao; leadId: string };

export type ProblemaFila =
  | { tipo: "sem_id"; secao: Secao; posicao: number }
  | { tipo: "id_invalido"; secao: Secao; leadId: string }
  | { tipo: "lead_inexistente"; secao: Secao; leadId: string }
  | { tipo: "repetido"; secao: Secao; leadId: string };

export type ResultadoValidacao = {
  ok: boolean;
  total: number;
  problemas: ProblemaFila[];
};

/** Todos os itens da fila, na ordem das seções gravadas. */
export function itensDaFila(secoes: FilaDoDia["secoes"]): ItemComSecao[] {
  const itens: ItemComSecao[] = [];
  for (const [secao, lista] of Object.entries(secoes ?? {}) as [Secao, ItemFila[] | undefined][]) {
    for (const item of lista ?? []) {
      itens.push({ secao, leadId: typeof item?.leadId === "string" ? item.leadId : "" });
    }
  }
  return itens;
}

/** Ids distintos e bem formados da fila, para buscar no banco. */
export function idsDaFila(secoes: FilaDoDia["secoes"]): string[] {
  return [...new Set(itensDaFila(secoes).map((i) => i.leadId).filter((id) => UUID.test(id)))];
}

/**
 * Confere a fila contra os ids que existem em `wa_leads`. Um lead em duas
 * seções também é problema: a montagem nunca faz isso (`usados`), então se
 * aparecer, alguma coisa fora da montagem mexeu na fila.
 */
export function validarFila(
  secoes: FilaDoDia["secoes"],
  existentes: ReadonlySet<string>,
): ResultadoValidacao {
  const problemas: ProblemaFila[] = [];
  const vistos = new Set<string>();
  let total = 0;
  for (const [secao, lista] of Object.entries(secoes ?? {}) as [Secao, ItemFila[] | undefined][]) {
    (lista ?? []).forEach((item, posicao) => {
      total += 1;
      const leadId = typeof item?.leadId === "string" ? item.leadId : "";
      if (!leadId) {
        problemas.push({ tipo: "sem_id", secao, posicao });
        return;
      }
      if (!UUID.test(leadId)) {
        problemas.push({ tipo: "id_invalido", secao, leadId });
        return;
      }
      if (!existentes.has(leadId)) problemas.push({ tipo: "lead_inexistente", secao, leadId });
      if (vistos.has(leadId)) problemas.push({ tipo: "repetido", secao, leadId });
      vistos.add(leadId);
    });
  }
  return { ok: problemas.length === 0, total, problemas };
}

/** Uma linha por problema, para o log e para a mensagem de erro. */
export function descreverProblemas(r: ResultadoValidacao, max = 10): string {
  const linhas = r.problemas.slice(0, max).map((p) => {
    switch (p.tipo) {
      case "sem_id":
        return `${p.secao}[${p.posicao}]: item sem leadId`;
      case "id_invalido":
        return `${p.secao}: leadId inválido "${p.leadId.slice(0, 40)}"`;
      case "lead_inexistente":
        return `${p.secao}: lead ${p.leadId} não existe em wa_leads`;
      case "repetido":
        return `${p.secao}: lead ${p.leadId} repetido na fila`;
    }
  });
  const resto = r.problemas.length - linhas.length;
  return linhas.join("; ") + (resto > 0 ? `; e mais ${resto}` : "");
}

export type DiferencaSecao = {
  secao: Secao;
  saiu: string[];
  entrou: string[];
  ordemMudou: boolean;
};

/**
 * Duas leituras da mesma fila, seção a seção. Vazio = idênticas. Serve ao
 * teste de "reler minutos depois" e a quem precisar comparar no log.
 */
export function compararFilas(
  a: FilaDoDia["secoes"],
  b: FilaDoDia["secoes"],
): DiferencaSecao[] {
  const secoes = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]) as Set<Secao>;
  const difs: DiferencaSecao[] = [];
  for (const secao of secoes) {
    const ia = (a?.[secao] ?? []).map((i) => i.leadId);
    const ib = (b?.[secao] ?? []).map((i) => i.leadId);
    const sa = new Set(ia);
    const sb = new Set(ib);
    const saiu = ia.filter((id) => !sb.has(id));
    const entrou = ib.filter((id) => !sa.has(id));
    const ordemMudou = saiu.length === 0 && entrou.length === 0 && ia.join() !== ib.join();
    if (saiu.length || entrou.length || ordemMudou) difs.push({ secao, saiu, entrou, ordemMudou });
  }
  return difs;
}

/** A fila não passou na validação: nada foi gravado. */
export class FilaInconsistenteError extends Error {
  constructor(public readonly validacao: ResultadoValidacao) {
    super(`Fila do dia inconsistente, não gravada: ${descreverProblemas(validacao)}`);
    this.name = "FilaInconsistenteError";
  }
}

/** Quais destes ids existem em `wa_leads`, lido na hora do banco. */
export async function leadsExistentes(
  admin: SupabaseClient,
  ids: string[],
): Promise<Set<string>> {
  const existentes = new Set<string>();
  for (let i = 0; i < ids.length; i += LOTE_IDS) {
    const lote = ids.slice(i, i + LOTE_IDS);
    const { data, error } = await admin.from("wa_leads").select("id").in("id", lote);
    // Falha de leitura não é "não existe": aborta em vez de concluir errado.
    if (error) throw new Error(`conferência dos leads da fila: ${error.message}`);
    for (const r of (data ?? []) as { id: string }[]) existentes.add(r.id);
  }
  return existentes;
}

/** Valida a fila contra o banco. Lança FilaInconsistenteError se não passar. */
export async function exigirFilaValida(
  admin: SupabaseClient,
  secoes: FilaDoDia["secoes"],
  momento: string,
): Promise<ResultadoValidacao> {
  const existentes = await leadsExistentes(admin, idsDaFila(secoes));
  const r = validarFila(secoes, existentes);
  if (!r.ok) {
    console.error(
      `[fila-do-dia] ${momento}: ${r.problemas.length} de ${r.total} itens não resolvem para lead: ${descreverProblemas(r, 50)}`,
    );
    throw new FilaInconsistenteError(r);
  }
  return r;
}
