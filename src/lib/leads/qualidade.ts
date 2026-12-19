import type { Lead } from "@/app/derma-lux/leads-types";

/**
 * Qualidade dos dados de um lead: o que falta e o que precisa de validação.
 *
 * A confiança vem da planilha (`extra`, colunas "Celular: confiança" e
 * "Instagram: confiança", com a "fonte" ao lado). "Média" quer dizer que o
 * dado foi achado num site de terceiro e pode ser de outra pessoa. Regra do
 * dono: nada de média confiança é contatado sem o aprovar dele.
 */

export type CampoValidavel = "celular" | "instagram";

type LeadQualidade = Pick<
  Lead,
  | "extra"
  | "phone_e164"
  | "instagram"
  | "city"
  | "specialty"
  | "display_name"
  | "sheet_name"
  | "clinic_name"
> & {
  validacao_celular?: "aprovado" | "rejeitado" | null;
  validacao_instagram?: "aprovado" | "rejeitado" | null;
  numero_errado_em?: string | null;
  whatsapp_existe?: boolean | null;
};

const ROTULO_EXTRA: Record<CampoValidavel, string> = {
  celular: "Celular",
  instagram: "Instagram",
};

function texto(extra: Lead["extra"], chave: string): string | null {
  const v = (extra as Record<string, unknown> | null)?.[chave];
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** "Média", "media", "médio" → média. */
function ehMedia(valor: string | null): boolean {
  return Boolean(valor && /^m[ée]di/i.test(valor.trim()));
}

/** A confiança e a fonte que a planilha trouxe para o campo. */
export function origemDoDado(
  lead: Pick<Lead, "extra">,
  campo: CampoValidavel,
): { confianca: string | null; fonte: string | null; site: string | null } {
  const base = ROTULO_EXTRA[campo];
  const confianca = texto(lead.extra, `${base}: confiança`);
  const fonte = texto(lead.extra, `${base}: fonte`);
  return { confianca, fonte, site: siteDe(fonte) };
}

/** O domínio de uma fonte que é link ("solutudo.com.br"), ou null. */
export function siteDe(fonte: string | null): string | null {
  if (!fonte) return null;
  const m = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9.-]+\.[a-z]{2,})(?:[/?#]|$)/i.exec(fonte.trim());
  return m ? m[1].toLowerCase() : null;
}

/** O campo veio com média confiança e o dono ainda não decidiu. */
export function precisaValidar(lead: LeadQualidade, campo: CampoValidavel): boolean {
  const decisao = campo === "celular" ? lead.validacao_celular : lead.validacao_instagram;
  if (decisao) return false;
  if (campo === "celular" && !lead.phone_e164) return false;
  if (campo === "instagram" && !lead.instagram) return false;
  return ehMedia(origemDoDado(lead, campo).confianca);
}

export type Pendencia = "cidade" | "especialidade" | "nome_completo" | "telefone" | "instagram";

export const PENDENCIA_ROTULO: Record<Pendencia, string> = {
  cidade: "Sem cidade",
  especialidade: "Sem especialidade",
  nome_completo: "Sem nome completo",
  telefone: "Sem telefone válido para WhatsApp",
  instagram: "Sem Instagram",
};

/**
 * Nome completo: duas palavras de verdade depois de tirar "Dr./Dra." e
 * "Clínica". "Dra. Ana" e "Clínica" sozinhos não bastam para achar a pessoa.
 */
function temNomeCompleto(lead: LeadQualidade): boolean {
  return [lead.sheet_name, lead.display_name, lead.clinic_name].some((n) => {
    const limpo = (n ?? "")
      .replace(/\b(dr|dra|doutor|doutora|cl[ií]nica|consult[oó]rio|instituto)\b\.?/gi, " ")
      .replace(/[^\p{L}\s]/gu, " ")
      .trim();
    return limpo.split(/\s+/).filter((p) => p.length >= 2).length >= 2;
  });
}

export function pendenciasDoLead(lead: LeadQualidade): Pendencia[] {
  const p: Pendencia[] = [];
  if (!lead.city?.trim()) p.push("cidade");
  if (!lead.specialty?.trim()) p.push("especialidade");
  if (!temNomeCompleto(lead)) p.push("nome_completo");
  if (!lead.phone_e164 || lead.numero_errado_em || lead.whatsapp_existe === false) {
    p.push("telefone");
  }
  if (!lead.instagram) p.push("instagram");
  return p;
}
