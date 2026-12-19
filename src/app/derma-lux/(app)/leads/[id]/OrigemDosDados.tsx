"use client";

import type { Lead } from "../../../leads-types";
import { origemDoDado, precisaValidar, type CampoValidavel } from "@/lib/leads/qualidade";
import { ValidarDado } from "../qualidade/ValidarDado";

/**
 * De onde vieram o celular e o Instagram, quando a planilha disse: a fonte
 * (o site de terceiro) e a confiança. Média confiança pede o aprovar do dono
 * antes de qualquer contato.
 */
export function OrigemDosDados({ lead }: { lead: Lead }) {
  const linhas = (["celular", "instagram"] as CampoValidavel[])
    .map((campo) => ({ campo, origem: origemDoDado(lead, campo) }))
    .filter(({ campo, origem }) => {
      const decisao = campo === "celular" ? lead.validacao_celular : lead.validacao_instagram;
      return origem.fonte || origem.confianca || decisao;
    });
  if (linhas.length === 0) return null;

  return (
    <div className="text-xs text-muted space-y-1">
      {linhas.map(({ campo, origem }) => {
        const decisao = campo === "celular" ? lead.validacao_celular : lead.validacao_instagram;
        const pendente = precisaValidar(lead, campo);
        return (
          <div key={campo} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>
              {campo === "celular" ? "Celular" : "Instagram"}
              {origem.site ? `: fonte ${origem.site}` : origem.fonte ? `: fonte ${origem.fonte.slice(0, 60)}` : ""}
              {origem.confianca ? ` · confiança ${origem.confianca.toLowerCase()}` : ""}
              {pendente ? " · fora da fila até você validar" : ""}
            </span>
            {pendente || decisao ? (
              <ValidarDado leadId={lead.id} campo={campo} atual={decisao ?? null} />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
