"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Alert, Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { copiarNaHora } from "@/lib/copiar";
import { instagramDirectUrl } from "@/lib/leads/instagram";
import { cn } from "@/lib/utils";
import type { Candidato, Janela, ResultadoJanelas } from "../../../janelas";
import { registrarOfertaJanela, removerOfertaJanela } from "../../../janelas-actions";
import { relativeDays } from "../../../leads-shared";
import { fmtDayHeading, toWhatsAppNumber } from "../../../shared";

/**
 * "Já ofereci", por janela e lead, é marcado sozinho ao copiar ou abrir a
 * mensagem. Vale o que está no banco (`janela_ofertas`), para o celular e o
 * computador verem a mesma coisa; o navegador guarda uma cópia para a marca
 * aparecer na hora, antes de o banco responder. É um lembrete do dono para
 * não mandar a mesma janela duas vezes: o que de fato saiu pelo WhatsApp
 * continua chegando pela sincronização, como em todo o Radar.
 */
const CHAVE_OFERECIDOS = "radar:janelas-oferecidas";

function lerOferecidos(): Set<string> {
  try {
    const bruto = localStorage.getItem(CHAVE_OFERECIDOS);
    return new Set(bruto ? (JSON.parse(bruto) as string[]) : []);
  } catch {
    return new Set();
  }
}

function gravarOferecidos(s: Set<string>) {
  try {
    // Só as últimas 500: janela vencida não volta, e a lista não cresce sem fim.
    localStorage.setItem(CHAVE_OFERECIDOS, JSON.stringify([...s].slice(-500)));
  } catch {
    // Navegador sem armazenamento: o marcador vale até fechar a tela.
  }
}

/** O que o banco sabe de uma oferta registrada (0023). */
export type EstadoOferta = {
  cliques: number;
  primeiro_clique_em: string | null;
  respondida_em: string | null;
  resposta_lead_id: string | null;
};

const PERIODO_LABEL = { dia: "dia inteiro livre", manha: "manhã livre", tarde: "tarde livre" };

function diaCurto(iso: string): string {
  const { day, dow } = fmtDayHeading(iso);
  return `${dow.replace("-feira", "")}, ${day}`;
}

export function JanelasClient({
  resultado,
  ofertas,
}: {
  resultado: ResultadoJanelas;
  ofertas: Record<string, EstadoOferta>;
}) {
  const { janelas, semCidade, leadsSemCidade } = resultado;
  const [oferecidos, setOferecidos] = useState<Set<string>>(new Set());
  // Desmarcados nesta tela: escondem a oferta do banco até a próxima carga.
  const [removidos, setRemovidos] = useState<Set<string>>(new Set());
  const [erroGravar, setErroGravar] = useState<string | null>(null);

  useEffect(() => {
    setOferecidos(lerOferecidos());
  }, []);

  /** Janela e lead de cada chave "janela|lead", para gravar no banco. */
  const porChave = new Map<string, { janela: Janela; c: Candidato }>();
  for (const j of janelas) {
    for (const c of [...j.candidatos, ...j.porDdd]) porChave.set(`${j.chave}|${c.leadId}`, { janela: j, c });
  }

  function noBanco(chave: string): boolean {
    const item = porChave.get(chave);
    return Boolean(item && ofertas[item.c.codigoOferta] && !removidos.has(chave));
  }

  function estaOferecido(chave: string): boolean {
    return oferecidos.has(chave) || noBanco(chave);
  }

  function lembrar(chave: string, oferecido: boolean) {
    setOferecidos((atual) => {
      if (atual.has(chave) === oferecido) return atual;
      const novo = new Set(atual);
      if (oferecido) novo.add(chave);
      else novo.delete(chave);
      gravarOferecidos(novo);
      return novo;
    });
    setRemovidos((atual) => {
      if (atual.has(chave) === !oferecido) return atual;
      const novo = new Set(atual);
      if (oferecido) novo.delete(chave);
      else novo.add(chave);
      return novo;
    });
  }

  function aoFalhar(r: { ok: boolean; error?: string }) {
    if (r.ok) return;
    setErroGravar(
      `${r.error ?? "Não consegui gravar no banco."} A marca vale só neste navegador por enquanto.`,
    );
  }

  /** Marca "já ofereci" sem desmarcar: copiar ou abrir a mensagem é oferecer. */
  function marcar(chave: string) {
    const jaNoBanco = noBanco(chave);
    lembrar(chave, true);
    const item = porChave.get(chave);
    if (jaNoBanco || !item) return;
    const { janela, c } = item;
    const cidade = c.ancora.cidade ?? janela.ancoras.find((a) => a.cidade)?.cidade;
    if (!cidade) return;
    setErroGravar(null);
    void registrarOfertaJanela({
      leadId: c.leadId,
      equipId: janela.equipId,
      data: janela.date,
      periodo: janela.periodo,
      equipNome: janela.equipNome,
      cidade: `${cidade.nome}/${cidade.uf}`,
    })
      .then(aoFalhar)
      .catch(() => aoFalhar({ ok: false }));
  }

  function alternar(chave: string) {
    if (!estaOferecido(chave)) {
      marcar(chave);
      return;
    }
    lembrar(chave, false);
    const item = porChave.get(chave);
    if (!item) return;
    setErroGravar(null);
    void removerOfertaJanela({
      leadId: item.c.leadId,
      equipId: item.janela.equipId,
      data: item.janela.date,
    })
      .then(aoFalhar)
      .catch(() => aoFalhar({ ok: false }));
  }

  /**
   * Em quais janelas cada lead já recebeu oferta: as gravadas no banco (0023,
   * de qualquer navegador) e as marcadas agora nesta tela. Quem recebeu uma
   * data sai das outras, para não chegar a mesma pessoa com duas datas.
   */
  const ofertadoEm = new Map<string, Set<string>>();
  const anotar = (leadId: string, chave: string) => {
    if (!ofertadoEm.has(leadId)) ofertadoEm.set(leadId, new Set());
    ofertadoEm.get(leadId)!.add(chave);
  };
  for (const j of janelas) {
    for (const c of [...j.candidatos, ...j.porDdd]) {
      if (estaOferecido(`${j.chave}|${c.leadId}`)) anotar(c.leadId, j.chave);
    }
  }

  return (
    <div className="space-y-6">
      {erroGravar ? (
        <Alert variant="warning" title="Já ofereci não foi gravado">
          {erroGravar}
        </Alert>
      ) : null}
      {janelas.length === 0 ? (
        <Alert variant="info" title="Nenhuma janela agora">
          Janela é um dia livre colado a uma locação marcada. Sem locação futura com cidade
          reconhecida, ou com os dias vizinhos ocupados, não há o que oferecer.
        </Alert>
      ) : (
        janelas.map((j) => (
          <JanelaCard
            key={j.chave}
            janela={j}
            estaOferecido={estaOferecido}
            alternar={alternar}
            marcar={marcar}
            ofertadoEm={ofertadoEm}
            ofertas={ofertas}
          />
        ))
      )}

      {semCidade.length > 0 ? (
        <Alert variant="warning" title="Locações sem cidade reconhecida">
          <p className="mb-2">
            Estas locações não geram janela porque não achei a cidade no endereço. Escreva
            &quot;Cidade - UF&quot; no fim do endereço na agenda (ou ligue a locação a um lead com
            cidade).
          </p>
          <ul className="list-disc list-inside space-y-0.5">
            {semCidade.map((a) => (
              <li key={a.rentalId}>
                {diaCurto(a.date)} · {a.client}
              </li>
            ))}
          </ul>
        </Alert>
      ) : null}

      {leadsSemCidade > 0 ? (
        <p className="text-xs text-muted">
          {leadsSemCidade} leads não têm cidade reconhecida. Eles só aparecem pelo DDD, numa lista
          à parte em cada janela. Preencher a cidade na planilha e reimportar coloca-os no raio.
        </p>
      ) : null}
    </div>
  );
}

function JanelaCard({
  janela,
  estaOferecido,
  alternar,
  marcar,
  ofertadoEm,
  ofertas,
}: {
  janela: Janela;
  estaOferecido: (chave: string) => boolean;
  alternar: (chave: string) => void;
  marcar: (chave: string) => void;
  ofertadoEm: Map<string, Set<string>>;
  ofertas: Record<string, EstadoOferta>;
}) {
  const [verDdd, setVerDdd] = useState(false);
  const [verOutraData, setVerOutraData] = useState(false);
  // Recebeu oferta de outra janela e não desta: fica escondido aqui.
  const outraData = (c: Candidato) => {
    const em = ofertadoEm.get(c.leadId);
    return Boolean(em && !em.has(janela.chave));
  };
  const candidatos = janela.candidatos.filter((c) => verOutraData || !outraData(c));
  const porDdd = janela.porDdd.filter((c) => verOutraData || !outraData(c));
  const escondidos =
    janela.candidatos.filter(outraData).length + janela.porDdd.filter(outraData).length;
  const cidades = Array.from(
    new Map(
      janela.ancoras.map((a) => [`${a.cidade?.nome}/${a.cidade?.uf}`, a]),
    ).values(),
  );

  return (
    <Card variant="bordered" className="p-4 md:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2 mb-1">
        <h2 className="font-display text-xl text-ink tracking-tight">
          {diaCurto(janela.date)} · {janela.equipNome}
        </h2>
        <Badge variant="info">{PERIODO_LABEL[janela.periodo]}</Badge>
      </div>
      <p className="text-sm text-muted mb-4">
        Colado em{" "}
        {janela.ancoras.map((a, i) => (
          <span key={a.rentalId}>
            {i > 0 ? " e " : ""}
            {a.client} ({diaCurto(a.date)}, {a.cidade?.nome}/{a.cidade?.uf})
          </span>
        ))}
        {cidades.some((a) => a.origem === "lead") ? " · cidade tirada da ficha do lead" : ""}
      </p>

      {escondidos > 0 ? (
        <p className="text-xs text-muted mb-2">
          {escondidos === 1
            ? "1 lead escondido porque já recebeu outra data."
            : `${escondidos} leads escondidos porque já receberam outra data.`}{" "}
          <button
            type="button"
            onClick={() => setVerOutraData((v) => !v)}
            className="underline hover:text-ink"
          >
            {verOutraData ? "Esconder" : "Mostrar"}
          </button>
        </p>
      ) : null}

      {candidatos.length === 0 ? (
        <p className="text-sm text-muted">
          {janela.candidatos.length === 0
            ? "Nenhum lead com cidade a até 100 km."
            : "Todos os leads do raio já receberam outra data."}
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {candidatos.map((c) => (
            <CandidatoLinha
              key={c.leadId}
              janela={janela}
              c={c}
              oferecido={estaOferecido(`${janela.chave}|${c.leadId}`)}
              outraData={outraData(c)}
              alternar={alternar}
              marcar={marcar}
              oferta={ofertas[c.codigoOferta]}
            />
          ))}
        </ul>
      )}
      {janela.totalCandidatos > janela.candidatos.length ? (
        <p className="text-xs text-muted mt-2">
          Mostrando os {janela.candidatos.length} primeiros de {janela.totalCandidatos} no raio.
        </p>
      ) : null}

      {janela.totalPorDdd > 0 ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setVerDdd((v) => !v)}
            className="text-sm text-muted hover:text-ink underline"
          >
            {verDdd ? "Esconder" : "Ver"} {janela.totalPorDdd} sem cidade, com o mesmo DDD
          </button>
          {verDdd ? (
            <ul className="divide-y divide-line mt-2">
              {porDdd.map((c) => (
                <CandidatoLinha
                  key={c.leadId}
                  janela={janela}
                  c={c}
                  oferecido={estaOferecido(`${janela.chave}|${c.leadId}`)}
                  outraData={outraData(c)}
                  alternar={alternar}
                  marcar={marcar}
                  oferta={ofertas[c.codigoOferta]}
                />
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

function CandidatoLinha({
  janela,
  c,
  oferecido,
  outraData,
  alternar,
  marcar,
  oferta,
}: {
  janela: Janela;
  c: Candidato;
  oferecido: boolean;
  /** Já recebeu oferta de outra janela (só aparece com "Mostrar"). */
  outraData: boolean;
  alternar: (chave: string) => void;
  marcar: (chave: string) => void;
  oferta: EstadoOferta | undefined;
}) {
  const [aberto, setAberto] = useState(false);
  const [copiado, setCopiado] = useState<"whatsapp" | "instagram" | null>(null);
  const numero = c.whatsapp === false ? null : toWhatsAppNumber(c.telefone);

  function copiar(texto: string, qual: "whatsapp" | "instagram") {
    // Síncrona primeiro: no iPhone o link do Instagram tira a página da frente
    // antes de a Clipboard API terminar (ver LeadDetailClient).
    if (!copiarNaHora(texto)) void navigator.clipboard.writeText(texto).catch(() => {});
    setCopiado(qual);
    setTimeout(() => setCopiado(null), 2000);
  }

  /**
   * A versão do direct leva o link. A cópia sai na hora, com o código já
   * pronto; a oferta é gravada no banco pelo `marcar`, em paralelo.
   */
  function copiarParaInstagram() {
    copiar(c.mensagemInstagram, "instagram");
    marcar(`${janela.chave}|${c.leadId}`);
  }

  return (
    <li className={cn("py-3", (oferecido || outraData) && "opacity-60")}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          href={`/derma-lux/leads/${c.leadId}`}
          className="font-medium text-ink hover:text-accent"
        >
          {c.nome}
        </Link>
        <span className="text-sm text-muted">
          {c.cidade ? `${c.cidade.nome}/${c.cidade.uf}` : `DDD ${c.ancora.cidade?.ddd}`}
          {c.km !== null ? ` · ${c.km === 0 ? "mesma cidade" : `${c.km} km`}` : ""}
        </span>
        {outraData ? <Badge variant="warning">já recebeu outra data</Badge> : null}
        {c.jaAlugou ? <Badge variant="success">já alugou</Badge> : null}
        {c.temperatura?.startsWith("quente") ? <Badge variant="danger">quente</Badge> : null}
        {c.temperatura === "morno" ? <Badge variant="warning">morno</Badge> : null}
        {c.interesseNoEquipamento ? <Badge variant="info">quer este laser</Badge> : null}
        {c.contato.estado === "devo_responder" ? (
          <Badge variant="danger">responder ele</Badge>
        ) : c.contato.estado === "aguardando_ele" && c.contato.desde ? (
          <span className="text-xs text-muted">
            {c.contato.canal === "fora"
              ? `chamado por fora, sem verificação ${relativeDays(c.contato.desde)}`
              : `✓ mandei no ${c.contato.canal} ${relativeDays(c.contato.desde)}`}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-3 mt-2 text-sm">
        {numero ? (
          <a
            href={`https://wa.me/${numero}?text=${encodeURIComponent(c.mensagem)}`}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => marcar(`${janela.chave}|${c.leadId}`)}
            className="font-medium text-ink underline hover:text-accent"
          >
            Abrir no WhatsApp
          </a>
        ) : null}
        {c.instagram ? (
          <a
            href={instagramDirectUrl(c.instagram)}
            onClick={copiarParaInstagram}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-ink underline hover:text-accent"
          >
            {copiado === "instagram" ? "Copiado ✓" : "Copiar e abrir no Instagram"}
          </a>
        ) : c.codigo ? (
          <button
            type="button"
            onClick={copiarParaInstagram}
            className="text-ink underline hover:text-accent"
          >
            {copiado === "instagram" ? "Copiado ✓" : "Copiar para o Instagram"}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            copiar(c.mensagem, "whatsapp");
            marcar(`${janela.chave}|${c.leadId}`);
          }}
          className="text-ink underline hover:text-accent"
        >
          {copiado === "whatsapp" ? "Copiado ✓" : "Copiar mensagem"}
        </button>
        <button
          type="button"
          onClick={() => setAberto((v) => !v)}
          className="text-muted underline hover:text-ink"
        >
          {aberto ? "Esconder" : "Ver"} mensagem
        </button>
        <label className="flex items-center gap-1.5 text-muted cursor-pointer ml-auto">
          <input
            type="checkbox"
            checked={oferecido}
            onChange={() => alternar(`${janela.chave}|${c.leadId}`)}
          />
          já ofereci
        </label>
      </div>

      {oferta ? <SituacaoDaOferta oferta={oferta} /> : null}

      {aberto ? (
        <pre className="mt-2 whitespace-pre-wrap font-sans text-sm bg-line/40 p-3 text-ink">
          {c.codigo ? c.mensagemInstagram : c.mensagem}
        </pre>
      ) : null}
    </li>
  );
}

/**
 * O que aconteceu com o link do direct. São fatos: o toque passou pelo nosso
 * servidor, e a resposta chegou no WhatsApp com o código.
 */
function SituacaoDaOferta({ oferta }: { oferta: EstadoOferta }) {
  if (oferta.respondida_em) {
    return (
      <p className="mt-1 text-sm font-medium text-ink">
        ✅ Respondeu no WhatsApp {relativeDays(oferta.respondida_em)}
        {oferta.resposta_lead_id ? (
          <>
            {" · "}
            <Link
              href={`/derma-lux/leads/${oferta.resposta_lead_id}`}
              className="underline hover:text-accent"
            >
              abrir a conversa
            </Link>
          </>
        ) : null}
      </p>
    );
  }
  if (oferta.cliques > 0) {
    return (
      <p className="mt-1 text-sm text-ink">
        👆 Tocou no link {oferta.cliques === 1 ? "1 vez" : `${oferta.cliques} vezes`} (
        {relativeDays(oferta.primeiro_clique_em)}), mas a mensagem ainda não chegou
      </p>
    );
  }
  // Sem toque e sem resposta: a marca "já ofereci" já diz o que há para dizer.
  return null;
}
