"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import {
  ORIGEM_ROTULO,
  STATUS_ENVIO_EXPLICACAO,
  STATUS_ENVIO_ROTULO,
  type OrigemEnvio,
  type StatusDoEnvio,
  type TipoEnvio,
} from "@/lib/whatsapp/envio-tipos";
import { dataHoraSP } from "../EnviarPeloRadar";

type NomeLead = { sheet_name: string | null; display_name: string | null } | null;

type Painel = {
  instalado: boolean;
  liberado?: boolean;
  numerosTeste?: string[];
  primeirosHoje?: { usados: number; limite: number };
  envios?: {
    id: string;
    lead_id: string | null;
    telefone: string;
    tipo: TipoEnvio;
    origem: OrigemEnvio;
    status: StatusDoEnvio;
    status_evolution: string | null;
    erro: string | null;
    criado_em: string;
    liberado_em: string | null;
    liberado_motivo: string | null;
    wa_leads: NomeLead;
  }[];
  log?: {
    id: number;
    envio_id: string | null;
    lead_id: string | null;
    evento: string;
    motivo: string | null;
    origem: string | null;
    criado_em: string;
    wa_leads: NomeLead;
  }[];
  erro?: string | null;
};

const EVENTO_ROTULO: Record<string, string> = {
  enviado: "Enviado",
  erro: "Erro",
  bloqueado_duplicado: "Bloqueado: repetido",
  bloqueado_pendente: "Bloqueado: envio pendente",
  bloqueado_limite: "Bloqueado: limite do dia",
  bloqueado_liberacao: "Bloqueado: envio a leads não liberado",
  bloqueado_lead: "Bloqueado: lead",
  liberado: "Reenvio liberado",
  config: "Configuração",
};

function nome(l: NomeLead): string {
  return l?.sheet_name || l?.display_name || "lead sem nome";
}

export function EnviosClient() {
  const [painel, setPainel] = useState<Painel | null>(null);
  const [aviso, setAviso] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const [numeros, setNumeros] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [conferindo, setConferindo] = useState(false);
  const [testeNumero, setTesteNumero] = useState("");
  const [testeTexto, setTesteTexto] = useState("Teste de envio pelo Radar (Lux Derma). Pode ignorar.");
  const [enviandoTeste, setEnviandoTeste] = useState(false);

  const carregar = useCallback(async () => {
    const res = await fetch("/api/whatsapp/envios", { cache: "no-store" });
    if (!res.ok) {
      setAviso({ tipo: "erro", texto: "Não consegui ler os envios." });
      return;
    }
    const p = (await res.json()) as Painel;
    setPainel(p);
    setNumeros((p.numerosTeste ?? []).join("\n"));
    setTesteNumero((atual) => atual || p.numerosTeste?.[0] || "");
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function config(mudanca: { liberado?: boolean; numerosTeste?: string[] }) {
    setSalvando(true);
    setAviso(null);
    try {
      const res = await fetch("/api/whatsapp/envios", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ acao: "config", ...mudanca }),
      });
      const r = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      setAviso(r?.ok ? { tipo: "ok", texto: "Salvo." } : { tipo: "erro", texto: r?.error ?? "Não consegui salvar." });
      await carregar();
    } finally {
      setSalvando(false);
    }
  }

  async function conferir() {
    setConferindo(true);
    try {
      const res = await fetch("/api/whatsapp/envios", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ acao: "status" }),
      });
      const r = (await res.json().catch(() => null)) as
        | { ok: true; conferidos: number; atualizados: number; naoEncontrados: number }
        | { ok: false; error: string }
        | null;
      setAviso(
        r?.ok
          ? {
              tipo: "ok",
              texto: `${r.conferidos} envio(s) conferido(s) na Evolution, ${r.atualizados} com status novo${r.naoEncontrados ? `, ${r.naoEncontrados} não encontrado(s) nas mensagens recentes` : ""}.${r.atualizados === 0 ? " Nada mudou: a lista acima já estava em dia (os avisos automáticos da Evolution atualizam sozinhos)." : ""}`,
            }
          : { tipo: "erro", texto: (r && "error" in r && r.error) || "Não consegui conferir." },
      );
      await carregar();
    } finally {
      setConferindo(false);
    }
  }

  async function enviarTeste() {
    setEnviandoTeste(true);
    setAviso(null);
    try {
      const res = await fetch("/api/whatsapp/enviar", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ telefone: testeNumero, texto: testeTexto, origem: "manual" }),
      });
      const r = (await res.json().catch(() => null)) as
        | { resultado: string; motivo?: string; mensagem?: string }
        | null;
      const textos: Record<string, string> = {
        enviado: "Teste enviado pelo servidor. Confira no celular de teste e toque em Conferir status.",
        ja_enviado: "Já enviado: este mesmo texto saiu para este número nas últimas 24 h, e nada saiu de novo (a trava funcionou).",
        pendente_bloqueado: "Há um envio igual sem confirmação: confira no celular antes de reenviar.",
      };
      setAviso({
        tipo: r?.resultado === "enviado" ? "ok" : "erro",
        texto:
          (r && (textos[r.resultado] ?? r.motivo ?? r.mensagem)) || "O servidor não respondeu.",
      });
      await carregar();
    } finally {
      setEnviandoTeste(false);
    }
  }

  if (!painel) return <p className="text-sm text-muted">Carregando…</p>;
  if (!painel.instalado) {
    return (
      <p className="text-sm text-muted">
        Ainda não instalado: falta rodar a migração 0043 no Supabase.
      </p>
    );
  }

  const primeiros = painel.primeirosHoje;
  // Status atual de cada envio (o webhook da Evolution atualiza wa_envios),
  // para o Registro mostrar ao lado do status gravado na hora do envio (#192).
  const statusAtual = new Map((painel.envios ?? []).map((e) => [e.id, e.status]));

  return (
    <div className="space-y-8">
      {aviso ? (
        <p className={cn("text-sm", aviso.tipo === "erro" ? "text-accent font-medium" : "text-ink")}>
          {aviso.texto}
        </p>
      ) : null}

      <section className="border border-line p-4 space-y-3">
        <h2 className="font-display text-xl text-ink">Liberação</h2>
        <p className="text-sm">
          {painel.liberado ? (
            <strong className="text-ink">Envio a leads liberado.</strong>
          ) : (
            <strong className="text-accent">
              Envio a leads bloqueado: só os números de teste recebem.
            </strong>
          )}
        </p>
        {primeiros ? (
          <p className="text-sm text-muted">
            Primeiros contatos no WhatsApp hoje: {primeiros.usados} de {primeiros.limite}.
          </p>
        ) : null}
        <Button
          size="sm"
          variant={painel.liberado ? "danger" : "secondary"}
          disabled={salvando}
          onClick={() => {
            const liberar = !painel.liberado;
            if (
              window.confirm(
                liberar
                  ? "Liberar o envio pelo servidor para os leads? A partir daqui o botão Enviar pelo WhatsApp manda de verdade."
                  : "Bloquear o envio a leads? Só os números de teste continuam recebendo.",
              )
            ) {
              void config({ liberado: liberar });
            }
          }}
        >
          {painel.liberado ? "Bloquear envio a leads" : "Liberar envio a leads"}
        </Button>
      </section>

      <section className="border border-line p-4 space-y-3">
        <h2 className="font-display text-xl text-ink">Teste com um número seu</h2>
        <label className="block text-sm text-muted">
          Números de teste (um por linha, com DDD; até 5)
          <textarea
            value={numeros}
            onChange={(e) => setNumeros(e.target.value)}
            rows={2}
            className="mt-1 w-full px-2 py-1 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none"
          />
        </label>
        <Button
          size="sm"
          variant="secondary"
          disabled={salvando}
          onClick={() =>
            void config({
              numerosTeste: numeros
                .split(/[\n,;]+/)
                .map((n) => n.trim())
                .filter(Boolean),
            })
          }
        >
          Salvar números de teste
        </Button>

        {(painel.numerosTeste ?? []).length > 0 ? (
          <div className="space-y-2 pt-2 border-t border-line">
            <label className="block text-sm text-muted">
              Enviar teste para
              <select
                value={testeNumero}
                onChange={(e) => setTesteNumero(e.target.value)}
                className="ml-2 text-sm bg-transparent border border-line px-1 py-0.5"
              >
                {(painel.numerosTeste ?? []).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <textarea
              value={testeTexto}
              onChange={(e) => setTesteTexto(e.target.value)}
              rows={3}
              className="w-full px-2 py-1 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none"
            />
            <Button size="sm" loading={enviandoTeste} disabled={!testeTexto.trim()} onClick={() => void enviarTeste()}>
              Enviar teste
            </Button>
            <p className="text-xs text-muted">
              Mandar o mesmo texto duas vezes testa a trava: a segunda tentativa volta como já enviado.
            </p>
          </div>
        ) : null}
      </section>

      <section className="space-y-2">
        <div className="flex items-center gap-3">
          <h2 className="font-display text-xl text-ink">Últimos envios</h2>
          <Button size="sm" variant="ghost" loading={conferindo} onClick={() => void conferir()}>
            Conferir status na Evolution
          </Button>
        </div>
        {(painel.envios ?? []).length === 0 ? (
          <p className="text-sm text-muted">Nenhum envio pelo servidor ainda.</p>
        ) : (
          <ul className="text-sm divide-y divide-line border-y border-line">
            {(painel.envios ?? []).map((e) => (
              <li key={e.id} className="py-1.5 flex flex-wrap gap-x-2">
                <span className="text-muted">{dataHoraSP(e.criado_em)}</span>
                {e.lead_id ? (
                  <Link href={`/derma-lux/leads/${e.lead_id}`} className="underline text-ink">
                    {nome(e.wa_leads)}
                  </Link>
                ) : (
                  <span className="text-ink">teste {e.telefone}</span>
                )}
                <strong title={STATUS_ENVIO_EXPLICACAO[e.status]}>{STATUS_ENVIO_ROTULO[e.status]}</strong>
                <span className="text-muted">
                  {ORIGEM_ROTULO[e.origem]} · {e.tipo.replace("_", " ")}
                  {e.liberado_em ? ` · reenvio liberado (${e.liberado_motivo ?? ""})` : ""}
                  {e.erro ? ` · ${e.erro}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="font-display text-xl text-ink">Registro</h2>
        <p className="text-xs text-muted">
          Cada envio, tentativa bloqueada e erro, com lead, horário e motivo. Sem o texto da mensagem.
          O registro guarda o status que a Evolution deu na hora do envio e não muda; ao lado,
          &ldquo;agora&rdquo; mostra o status atual, o mesmo da lista acima.
        </p>
        <ul className="text-sm divide-y divide-line border-y border-line">
          {(painel.log ?? []).map((l) => (
            <li key={l.id} className="py-1.5 flex flex-wrap gap-x-2">
              <span className="text-muted">{dataHoraSP(l.criado_em)}</span>
              <strong
                className={cn(
                  l.evento.startsWith("bloqueado") || l.evento === "erro" ? "text-accent" : "text-ink",
                )}
              >
                {EVENTO_ROTULO[l.evento] ?? l.evento}
              </strong>
              {l.lead_id ? (
                <Link href={`/derma-lux/leads/${l.lead_id}`} className="underline">
                  {nome(l.wa_leads)}
                </Link>
              ) : null}
              <span className="text-muted">
                {l.origem ? `${l.origem} · ` : ""}
                {l.evento === "enviado" && l.motivo
                  ? l.motivo.replace("Evolution:", "Evolution no envio:")
                  : (l.motivo ?? "")}
              </span>
              {l.evento === "enviado" && l.envio_id && statusAtual.get(l.envio_id) ? (
                <span title={STATUS_ENVIO_EXPLICACAO[statusAtual.get(l.envio_id)!]}>
                  · agora: <strong>{STATUS_ENVIO_ROTULO[statusAtual.get(l.envio_id)!]}</strong>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
