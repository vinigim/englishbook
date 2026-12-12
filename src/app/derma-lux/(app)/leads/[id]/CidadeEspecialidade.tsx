"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { reanalyzeLead, salvarCidadeEspecialidade } from "../../../leads-actions";

/**
 * Especialidade e cidade no cabeçalho da ficha, com "editar".
 *
 * A cidade escrita nas instruções da IA não chegava ao campo, e é o campo que
 * a fila, as Janelas da rota e o filtro por cidade leem. Depois de salvar, a
 * análise roda de novo (sem gerar mensagem), como ao salvar o @.
 */
export function CidadeEspecialidade({
  leadId,
  especialidade,
  cidade,
  uf,
}: {
  leadId: string;
  especialidade: string | null;
  cidade: string | null;
  uf: string | null;
}) {
  const router = useRouter();
  const [aberto, setAberto] = useState(false);
  const [esp, setEsp] = useState(especialidade ?? "");
  const [cid, setCid] = useState(cidade ?? "");
  const [estado, setEstado] = useState(uf ?? "");
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [salvando, startSalvar] = useTransition();

  const local = [cidade, uf].filter(Boolean).join("/");
  const resumo = [especialidade, local].filter(Boolean).join(" · ");

  function abrir() {
    setEsp(especialidade ?? "");
    setCid(cidade ?? "");
    setEstado(uf ?? "");
    setErro(null);
    setAviso(null);
    setAberto(true);
  }

  function salvar(e: React.FormEvent) {
    e.preventDefault();
    setErro(null);
    setAviso(null);
    startSalvar(async () => {
      const r = await salvarCidadeEspecialidade(leadId, {
        specialty: esp,
        city: cid,
        uf: estado,
      });
      if (!r.ok) {
        setErro(r.error ?? "Não consegui salvar.");
        return;
      }
      setAberto(false);
      const partes: string[] = [];
      if (r.cidadeReconhecida === false) {
        partes.push(
          "Não achei essa cidade na lista de municípios; confira a grafia e a UF, porque as Janelas da rota usam ela.",
        );
      }
      const a = await reanalyzeLead(leadId, { force: false, gerarRascunho: false });
      partes.unshift(
        a.ok ? "Salvo e análise atualizada." : `Salvo. A análise não atualizou agora: ${a.error ?? "tente de novo"}.`,
      );
      setAviso(partes.join(" "));
      router.refresh();
    });
  }

  if (!aberto) {
    return (
      <div className="text-muted">
        <p>
          {resumo || "Especialidade e cidade não informadas"}
          <button
            type="button"
            onClick={abrir}
            className="ml-2 text-xs underline hover:text-ink"
          >
            editar
          </button>
        </p>
        {aviso ? <p className="text-xs mt-1">{aviso}</p> : null}
      </div>
    );
  }

  return (
    <form onSubmit={salvar} className="space-y-1.5 max-w-sm text-xs text-muted">
      <Input
        autoFocus
        placeholder="Especialidade (ex.: Dermatologia)"
        value={esp}
        onChange={(e) => setEsp(e.target.value)}
        className="h-9 text-sm"
      />
      <div className="flex gap-2">
        <Input
          placeholder="Cidade"
          value={cid}
          onChange={(e) => setCid(e.target.value)}
          className="h-9 text-sm flex-1"
        />
        <Input
          placeholder="UF"
          value={estado}
          maxLength={2}
          onChange={(e) => setEstado(e.target.value.toUpperCase())}
          className="h-9 text-sm w-16"
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={salvando}>
          {salvando ? "Salvando…" : "Salvar"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={salvando}
          onClick={() => setAberto(false)}
        >
          Cancelar
        </Button>
      </div>
      {erro ? <p className="text-accent font-medium">{erro}</p> : null}
    </form>
  );
}
