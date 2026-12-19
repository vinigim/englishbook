"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { cn } from "@/lib/utils";
import {
  ACTION_LABEL,
  EFFECTIVE_TEMPERATURES,
  isConfirmada,
  LEAD_STATUS_LABEL,
  STAGE_LABEL,
  TEMPERATURE_LABEL,
  type EffectiveTemperature,
  type LeadStatus,
} from "@/lib/leads/taxonomy";
import {
  daysSince,
  estadoContato,
  instagramDoLead,
  leadDisplayName,
  messagePreview,
  paraReativar,
  relativeDays,
  respostaEfetiva,
  situacaoEfetiva,
  temWhatsApp,
  temperaturaEfetiva,
} from "../../leads-shared";
import type { LeadInboxRow } from "../../leads-types";
import { BuscaInstagramLote } from "./BuscaInstagramLote";
import { FilaDoDia } from "./FilaDoDia";
import type { FilaDoDia as FilaDoDiaTipo, LimitesHoje } from "../../fila-do-dia";
import {
  guardarFiltrosDoRadar,
  marcarLeadAbertoDoRadar,
  rolagemGuardadaDoRadar,
} from "./filtros-radar";

const TEMPERATURE_VARIANT: Record<
  EffectiveTemperature,
  "danger" | "info" | "neutral"
> = {
  quente: "danger",
  morno: "info",
  frio: "neutral",
  quente_confirmado: "danger",
  frio_confirmado: "neutral",
};

type Filtro =
  | "todos"
  | EffectiveTemperature
  | "sem_analise"
  | "aguardando_resposta"
  | "nunca_abordado"
  | "nunca_abordado_com_whatsapp"
  | "nunca_abordado_sem_whatsapp"
  | "aguardando_ele"
  | "resposta_automatica"
  | "nunca_respondeu"
  | "reativar"
  | "sem_whatsapp";

// Os confirmados ficam ao lado da temperatura correspondente, não no fim: a
// leitura natural da barra é do mais quente para o mais frio.
//
// Os três últimos não são temperatura: são de quem é a bola. Ficam nesta mesma
// linha porque a alternativa era uma terceira fila de chips, e a barra já tem
// duas. "Devo responder" chamava-se "Esperando resposta", nome que dizia o
// contrário do que faz — ele marca quem FALOU por último, não quem está
// esperando a resposta dele.
const FILTROS: { id: Filtro; label: string }[] = [
  { id: "todos", label: "Todos" },
  { id: "quente", label: "Quentes" },
  { id: "quente_confirmado", label: "Quente confirmado" },
  { id: "morno", label: "Mornos" },
  { id: "frio", label: "Frios" },
  { id: "frio_confirmado", label: "Frio confirmado" },
  { id: "aguardando_resposta", label: "Devo responder" },
  { id: "resposta_automatica", label: "Resposta automática" },
  { id: "reativar", label: "Reativar ex-cliente" },
  { id: "nunca_abordado", label: "Nunca abordado" },
  { id: "nunca_abordado_com_whatsapp", label: "Nunca abordado com WhatsApp" },
  { id: "nunca_abordado_sem_whatsapp", label: "Nunca abordado sem WhatsApp" },
  { id: "aguardando_ele", label: "Aguardando ele" },
  { id: "nunca_respondeu", label: "Nunca respondeu" },
  { id: "sem_analise", label: "Sem análise" },
  { id: "sem_whatsapp", label: "Sem WhatsApp" },
];

/**
 * Situação é uma dimensão INDEPENDENTE da temperatura.
 *
 * Por isso duas linhas de filtro em vez de uma fila só: com 13 chips exclusivos
 * a barra viraria rolagem infinita no celular, e — mais importante — não daria
 * para pedir "cliente ativo E quente", que é a pergunta que interessa.
 */
type FiltroSituacao = "todas" | LeadStatus;

const FILTROS_SITUACAO: { id: FiltroSituacao; label: string }[] = [
  { id: "todas", label: "Todas" },
  { id: "cliente", label: "Cliente ativo" },
  { id: "inativo", label: "Cliente inativo" },
  { id: "em_conversa", label: "Em conversa" },
  { id: "novo", label: "Novo" },
  { id: "descartado", label: "Descartado" },
];

/**
 * Canais: a terceira linha, calculada — o dono não marca nada aqui.
 *
 * Dois grupos independentes na mesma linha, cada um com o seu "todos", porque
 * a pergunta útil é combinada: "tem Instagram e ainda não recebeu WhatsApp".
 * Como as outras linhas, combina por interseção.
 *
 * Descartado e cliente ativo ficam fora de todos os chips de canal: um já foi
 * posto de lado, o outro já está fechado — nenhum dos dois é prospecção.
 * Cliente inativo continua, porque é para reabordar. Situação EFETIVA, a mesma
 * dos filtros "Descartado" e "Cliente ativo".
 */
type FiltroInstagram = "todos" | "com" | "sem" | "nao_encontrado" | "nao_enviei_ig";
type FiltroWhatsApp = "todos" | "enviei" | "nao_enviei";

const FILTROS_INSTAGRAM: { id: Exclude<FiltroInstagram, "todos">; label: string }[] = [
  { id: "com", label: "Com Instagram" },
  { id: "sem", label: "Sem Instagram" },
  { id: "nao_encontrado", label: "Instagram não encontrado" },
  { id: "nao_enviei_ig", label: "Não mandei no Instagram" },
];

const FILTROS_WHATSAPP: { id: Exclude<FiltroWhatsApp, "todos">; label: string }[] = [
  { id: "enviei", label: "Já mandei no WhatsApp" },
  { id: "nao_enviei", label: "Não mandei no WhatsApp" },
];

function foraDosCanais(row: LeadInboxRow): boolean {
  const situacao = situacaoEfetiva(row.lead, row.rentals);
  return situacao === "descartado" || situacao === "cliente";
}

/**
 * "com" / "sem" / "nao_encontrado", ou null para descartado e cliente ativo.
 * O @ vem da mesma fonte do botão da ficha e vence a marca de não encontrado:
 * achado depois, o lead volta para "Com Instagram" sem ninguém limpar nada.
 */
function grupoInstagram(row: LeadInboxRow): "com" | "sem" | "nao_encontrado" | null {
  if (foraDosCanais(row)) return null;
  if (instagramDoLead(row.lead)) return "com";
  return row.lead.instagram_nao_encontrado_em ? "nao_encontrado" : "sem";
}

/**
 * "Não mandei no Instagram": um recorte de "Com Instagram" — tem o @ e ainda
 * não recebeu nada pelo direct. Enviado é o botão "Já enviei pelo Instagram"
 * (`instagram_sent_at`), porque o direct não sincroniza. Não olha o WhatsApp:
 * para cruzar os dois canais, combine com o grupo do WhatsApp.
 */
function naoMandeiNoInstagram(row: LeadInboxRow, directFeito: Set<string>): boolean {
  if (grupoInstagram(row) !== "com" || row.lead.instagram_sent_at) return false;
  // O mesmo @ em outro card (a clínica de vários médicos, um duplicado) que
  // já recebeu direct: esse perfil já recebeu, e não pode aparecer aqui.
  const handle = instagramDoLead(row.lead)?.toLowerCase();
  return !handle || !directFeito.has(handle);
}

/** Os @ que já receberam direct em algum card. */
function perfisComDirect(rows: LeadInboxRow[]): Set<string> {
  const feitos = new Set<string>();
  for (const r of rows) {
    if (!r.lead.instagram_sent_at) continue;
    const h = instagramDoLead(r.lead)?.toLowerCase();
    if (h) feitos.add(h);
  }
  return feitos;
}

function noFiltroInstagram(
  row: LeadInboxRow,
  f: FiltroInstagram,
  directFeito: Set<string>,
): boolean {
  if (f === "todos") return true;
  if (f === "nao_enviei_ig") return naoMandeiNoInstagram(row, directFeito);
  return grupoInstagram(row) === f;
}

/**
 * Já mandamos mensagem pelo WhatsApp? Só o fato conta, como em estadoContato():
 * a sincronização trazer de volta uma mensagem nossa (`last_outbound_at`).
 * Copiar o rascunho ou abrir o wa.me não conta.
 *
 * Fora: descartado, cliente ativo e quem o WhatsApp CONFIRMOU não ter conta, fixo ou celular.
 * Número ainda não verificado continua em "Não mandei" — a mesma régua de
 * "Nunca abordado sem WhatsApp" —, e "Verificar números no WhatsApp" (ou abrir
 * a ficha) tira a dúvida.
 */
function grupoWhatsApp(row: LeadInboxRow): "enviei" | "nao_enviei" | null {
  if (foraDosCanais(row)) return null;
  if (row.lead.last_outbound_at) return "enviei";
  if (temWhatsApp(row.lead) === false) return null;
  return "nao_enviei";
}

function instagramArroba(lead: LeadInboxRow["lead"]): string | null {
  const handle = instagramDoLead(lead);
  return handle ? `@${handle}` : null;
}

const CANAL_LABEL = { whatsapp: "WhatsApp", instagram: "Instagram", fora: "por fora" } as const;

/** O chip e o estado têm nomes diferentes porque o chip é mais antigo que o estado. */
const ESTADO_DO_FILTRO = {
  aguardando_resposta: "devo_responder",
  nunca_abordado: "nunca_abordado",
  aguardando_ele: "aguardando_ele",
} as const;

function lerFiltro(v: string | null): Filtro {
  return FILTROS.some((f) => f.id === v) ? (v as Filtro) : "todos";
}

function lerInstagram(v: string | null): FiltroInstagram {
  return v === "com" || v === "sem" || v === "nao_encontrado" || v === "nao_enviei_ig"
    ? v
    : "todos";
}

function lerWhatsApp(v: string | null): FiltroWhatsApp {
  return v === "enviei" || v === "nao_enviei" ? v : "todos";
}

function lerSituacao(v: string | null): FiltroSituacao {
  return FILTROS_SITUACAO.some((f) => f.id === v)
    ? (v as FiltroSituacao)
    : "todas";
}

/**
 * Frio confirmado sai de "Devo responder".
 *
 * O dono já decidiu que não vai investir nesse contato; mantê-lo na fila de
 * resposta só empurrava para baixo quem de fato espera retorno. O estado
 * continua "devo responder" — é um fato, e a IA e a tela do lead o usam —,
 * só não entra na fila. Por isso a soma dos três chips de contato pode ficar
 * abaixo do total: a diferença são esses leads.
 */
function foraDoDevoResponder(row: LeadInboxRow): boolean {
  return temperaturaEfetiva(row.lead, row.analysis) === "frio_confirmado";
}

/**
 * Descartado sai de "Nunca abordado".
 *
 * Mesma lógica do frio confirmado acima: o dono já decidiu não abordar, e
 * deixá-lo na lista de primeiro contato só misturava quem ainda vale a pena
 * com quem já foi posto de lado. O estado continua "nunca abordado" — dá para
 * descartar quem nunca foi abordado, e a tela do lead mostra isso —, só não
 * entra no chip. Usa a situação EFETIVA, a mesma do filtro "Descartado".
 */
function foraDoNuncaAbordado(row: LeadInboxRow): boolean {
  return situacaoEfetiva(row.lead, row.rentals) === "descartado";
}

/**
 * "Nunca abordado sem WhatsApp": a fila do Instagram.
 *
 * Um recorte de "Nunca abordado" (mesma regra, descartado fora) para quem o
 * WhatsApp CONFIRMOU não ter conta (`temWhatsApp === false`, verificação da
 * 0020). Fixo ainda não verificado fica de fora: muita clínica tem WhatsApp
 * Business no fixo, e o botão de verificação em lote da caixa resolve a dúvida.
 * Não entra na conta dos três chips de contato: é um subconjunto de um deles.
 */
function nuncaAbordadoSemWhatsApp(row: LeadInboxRow): boolean {
  return (
    estadoContato(row.lead).estado === "nunca_abordado" &&
    !foraDoNuncaAbordado(row) &&
    temWhatsApp(row.lead) === false
  );
}

/**
 * "Nunca abordado com WhatsApp": a fila do primeiro contato pelo WhatsApp.
 *
 * O espelho do chip acima: mesmo recorte de "Nunca abordado" (descartado fora),
 * só que para quem o WhatsApp CONFIRMOU ter conta. Não verificado fica de fora
 * dos dois — o botão de verificação em lote da caixa (fixo e celular) o põe em
 * um deles. Também não entra na conta dos três chips de contato.
 */
function nuncaAbordadoComWhatsApp(row: LeadInboxRow): boolean {
  return (
    estadoContato(row.lead).estado === "nunca_abordado" &&
    !foraDoNuncaAbordado(row) &&
    temWhatsApp(row.lead) === true
  );
}

/**
 * "Sem WhatsApp": todo lead que o WhatsApp confirmou não ter conta, fixo ou
 * celular, em qualquer estado e situação — descartado incluído.
 *
 * É para análise, não uma fila: o recorte de "Nunca abordado sem WhatsApp"
 * esconde os descartados, e aqui eles entram para que a linha de situação
 * consiga separá-los. Não verificado fica de fora, como lá.
 */
function semWhatsApp(row: LeadInboxRow): boolean {
  return temWhatsApp(row.lead) === false;
}

/**
 * Os chips "Resposta automática" e "Nunca respondeu" seguem
 * `respostaEfetiva()`: a marcação do dono na ficha (0029) e, sem ela, a regra.
 * A regra de texto roda no servidor com a mensagem inteira
 * (`row.respostaAutomatica`); "Devo responder" continua igual.
 */
function tipoResposta(row: LeadInboxRow) {
  return respostaEfetiva(
    row.lead,
    row.respostaAutomatica === true,
    Boolean(row.rentals?.ultima),
  );
}

function respostaAutomatica(row: LeadInboxRow): boolean {
  return tipoResposta(row) === "automatica";
}

function nuncaRespondeu(row: LeadInboxRow): boolean {
  return tipoResposta(row) === "nunca_respondeu";
}

/**
 * "Reativar ex-cliente": a regra está em `paraReativar()`. Frio confirmado sai
 * pelo mesmo motivo de "Devo responder": o dono já decidiu não investir.
 */
function reativar(row: LeadInboxRow): boolean {
  return (
    paraReativar(row.lead, row.rentals) &&
    temperaturaEfetiva(row.lead, row.analysis) !== "frio_confirmado"
  );
}

/**
 * Ordem da fila de reativação: quem mais deixou na agenda primeiro (total em
 * R$, depois número de locações); empate, quem está parado há mais tempo.
 */
function ordemReativar(a: LeadInboxRow, b: LeadInboxRow): number {
  const valor = (b.rentals?.total_brl ?? 0) - (a.rentals?.total_brl ?? 0);
  if (valor !== 0) return valor;
  const vezes = (b.rentals?.total ?? 0) - (a.rentals?.total ?? 0);
  if (vezes !== 0) return vezes;
  return (a.rentals?.ultima ?? "").localeCompare(b.rentals?.ultima ?? "");
}

/** Desde quando ele espera resposta, para ordenar a fila. */
function desdeMs(row: LeadInboxRow): number {
  const desde = estadoContato(row.lead).desde;
  const t = desde ? new Date(desde).getTime() : NaN;
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/** Data da última mensagem da conversa, a mesma que o card mostra. */
function ultimaMensagemMs(row: LeadInboxRow): number | null {
  const t = row.lead.last_message_at
    ? new Date(row.lead.last_message_at).getTime()
    : NaN;
  return Number.isNaN(t) ? null : t;
}

export function InboxClient({
  rows,
  fila,
  limites,
}: {
  rows: LeadInboxRow[];
  fila: FilaDoDiaTipo | null;
  limites?: LimitesHoje;
}) {
  // Os filtros moram na URL. Antes moravam só no estado do componente, e abrir
  // um lead e voltar zerava tudo — o dono refazia a mesma filtragem a cada
  // lead que conferia. Na URL, o "Voltar" do navegador já traz de volta, e o
  // "← Voltar ao radar" usa a cópia guardada em guardarFiltrosDoRadar().
  const params = useSearchParams();
  const [filtro, setFiltro] = useState<Filtro>(() => lerFiltro(params.get("filtro")));
  const [situacao, setSituacao] = useState<FiltroSituacao>(() =>
    lerSituacao(params.get("situacao")),
  );
  const [instagram, setInstagram] = useState<FiltroInstagram>(() =>
    lerInstagram(params.get("instagram")),
  );
  const [whatsapp, setWhatsapp] = useState<FiltroWhatsApp>(() =>
    lerWhatsApp(params.get("whatsapp")),
  );
  const [busca, setBusca] = useState(() => params.get("busca") ?? "");

  useEffect(() => {
    const q = new URLSearchParams();
    if (filtro !== "todos") q.set("filtro", filtro);
    if (situacao !== "todas") q.set("situacao", situacao);
    if (instagram !== "todos") q.set("instagram", instagram);
    if (whatsapp !== "todos") q.set("whatsapp", whatsapp);
    if (busca.trim()) q.set("busca", busca);
    const query = q.toString();
    // replaceState, e não router.replace: cada tecla da busca viraria uma
    // navegação do Next, com nova renderização no servidor. O Next 15 escuta
    // o history nativo, então useSearchParams continua em dia.
    window.history.replaceState(
      null,
      "",
      query ? `${window.location.pathname}?${query}` : window.location.pathname,
    );
    guardarFiltrosDoRadar(query);
  }, [filtro, situacao, instagram, whatsapp, busca]);

  // De volta de um lead: a lista volta para onde estava (ver
  // rolagemGuardadaDoRadar). useLayoutEffect para o salto acontecer antes da
  // pintura, sem a lista aparecer no topo e depois pular.
  const router = useRouter();
  const ultimaAtualizacao = useRef(0);
  useLayoutEffect(() => {
    const y = rolagemGuardadaDoRadar();
    if (y === null) return;
    window.scrollTo(0, y);
    // O navegador e o Next também tentam restaurar a rolagem no "Voltar";
    // se um deles chegar depois, este segundo quadro corrige.
    const quadro = requestAnimationFrame(() => window.scrollTo(0, y));
    // A lista que voltou pode ser a cópia de antes de abrir o lead. A mensagem
    // enviada pelo WhatsApp só chega pela sincronização, então busca os dados
    // de novo em segundo plano: a tela continua usável, e o ✓ da Fila do dia
    // aparece quando a resposta chega.
    ultimaAtualizacao.current = Date.now();
    router.refresh();
    return () => cancelAnimationFrame(quadro);
  }, [router]);

  // Voltar do app do WhatsApp para o navegador também atualiza: é o caminho
  // de quem manda a mensagem pelo celular. A sincronização leva alguns
  // segundos, então repete uma vez depois de 15 s. No máximo uma busca a cada
  // 10 s, porque cada uma remonta a lista inteira no servidor.
  useEffect(() => {
    let depois: ReturnType<typeof setTimeout> | undefined;
    const atualizar = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - ultimaAtualizacao.current < 10_000) return;
      ultimaAtualizacao.current = Date.now();
      router.refresh();
    };
    const aoVoltar = () => {
      if (document.visibilityState !== "visible") return;
      atualizar();
      clearTimeout(depois);
      depois = setTimeout(atualizar, 15_000);
    };
    document.addEventListener("visibilitychange", aoVoltar);
    return () => {
      document.removeEventListener("visibilitychange", aoVoltar);
      clearTimeout(depois);
    };
  }, [router]);

  // Cada linha de chips rola na horizontal no celular, e um chip ligado lá no
  // fim ficava fora da tela: a lista vinha vazia sem nada aparentemente
  // selecionado. Rola cada linha até o chip ligado — só a linha, não a página.
  const barra = useRef<HTMLDivElement>(null);
  useEffect(() => {
    barra.current
      ?.querySelectorAll<HTMLElement>('[aria-pressed="true"]')
      .forEach((chip) => {
        const linha = chip.parentElement;
        if (!linha) return;
        const fora =
          chip.offsetLeft < linha.scrollLeft ||
          chip.offsetLeft + chip.offsetWidth > linha.scrollLeft + linha.clientWidth;
        if (fora) linha.scrollTo({ left: chip.offsetLeft - 8, behavior: "smooth" });
      });
  }, [filtro, situacao, instagram, whatsapp]);

  const algumFiltro =
    filtro !== "todos" ||
    situacao !== "todas" ||
    instagram !== "todos" ||
    whatsapp !== "todos" ||
    busca.trim() !== "";

  function limparFiltros() {
    setFiltro("todos");
    setSituacao("todas");
    setInstagram("todos");
    setWhatsapp("todos");
    setBusca("");
  }

  const directFeito = useMemo(() => perfisComDirect(rows), [rows]);

  const visiveis = useMemo(() => {
    const termo = busca.trim().toLowerCase();

    const filtrados = rows.filter((row) => {
      // As duas linhas se COMBINAM: interseção, não união.
      if (
        situacao !== "todas" &&
        situacaoEfetiva(row.lead, row.rentals) !== situacao
      ) {
        return false;
      }

      if (!noFiltroInstagram(row, instagram, directFeito)) return false;
      if (whatsapp !== "todos" && grupoWhatsApp(row) !== whatsapp) return false;

      if (filtro === "sem_analise" && row.analysis) return false;
      // Os três estados de contato são excludentes, então um `switch` de
      // igualdade basta. A soma dos chips só não fecha com o total por causa
      // dos frios confirmados tirados de "Devo responder" e dos descartados
      // tirados de "Nunca abordado".
      if (
        (filtro === "aguardando_resposta" ||
          filtro === "nunca_abordado" ||
          filtro === "aguardando_ele") &&
        ESTADO_DO_FILTRO[filtro] !== estadoContato(row.lead).estado
      ) {
        return false;
      }
      if (filtro === "aguardando_resposta" && foraDoDevoResponder(row)) {
        return false;
      }
      if (filtro === "nunca_abordado" && foraDoNuncaAbordado(row)) {
        return false;
      }
      if (filtro === "nunca_abordado_com_whatsapp" && !nuncaAbordadoComWhatsApp(row)) {
        return false;
      }
      if (filtro === "nunca_abordado_sem_whatsapp" && !nuncaAbordadoSemWhatsApp(row)) {
        return false;
      }
      if (filtro === "sem_whatsapp" && !semWhatsApp(row)) return false;
      if (filtro === "resposta_automatica" && !respostaAutomatica(row)) return false;
      if (filtro === "nunca_respondeu" && !nuncaRespondeu(row)) return false;
      if (filtro === "reativar" && !reativar(row)) return false;
      // O filtro de temperatura usa a EFETIVA: se o dono marcou à mão, é essa
      // que vale — senão o lead sumiria do chip que ele mesmo escolheu.
      if (
        EFFECTIVE_TEMPERATURES.includes(filtro as EffectiveTemperature) &&
        temperaturaEfetiva(row.lead, row.analysis) !== filtro
      ) {
        return false;
      }

      if (!termo) return true;
      const alvo = [
        leadDisplayName(row.lead),
        // Os nomes alternativos entram SEMPRE, não só quando são o exibido.
        // Se o display_name vier ruim — e já veio, quando o pushName do
        // WhatsApp era o próprio LID — o nome da planilha continua achável.
        row.lead.sheet_name,
        row.lead.display_name,
        row.lead.clinic_name,
        row.lead.specialty,
        row.lead.city,
        row.lead.phone_e164,
        // Às vezes o @ é a única coisa que se lembra do lead. Com o arroba
        // junto porque é assim que se digita o nome de um perfil.
        instagramArroba(row.lead),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return alvo.includes(termo);
    });

    // "Devo responder" é uma fila: quem está esperando há mais tempo vem
    // primeiro.
    if (filtro === "aguardando_resposta") {
      return filtrados
        .slice()
        .sort((a, b) => desdeMs(a) - desdeMs(b));
    }

    // "Reativar ex-cliente" também é fila, mas por valor: o melhor cliente
    // parado vale mais que a conversa mais antiga.
    if (filtro === "reativar") return filtrados.slice().sort(ordemReativar);

    // Com algum chip ligado, as conversas mais antigas vêm primeiro — filtrar
    // é ir atrás de quem ficou para trás. Sem filtro ("Todos" e "Todas"), as
    // mais novas primeiro, para ver o que acabou de chegar. A busca não conta
    // como filtro. Lead sem mensagem vai para o fim nas duas ordens; empates
    // mantêm a ordem de prioridade do servidor (o sort é estável).
    const antigasPrimeiro =
      filtro !== "todos" ||
      situacao !== "todas" ||
      instagram !== "todos" ||
      whatsapp !== "todos";
    return filtrados.slice().sort((a, b) => {
      const ta = ultimaMensagemMs(a);
      const tb = ultimaMensagemMs(b);
      if (ta === null || tb === null) {
        return ta === tb ? 0 : ta === null ? 1 : -1;
      }
      return antigasPrimeiro ? ta - tb : tb - ta;
    });
  }, [rows, filtro, situacao, instagram, whatsapp, busca, directFeito]);

  const contagem = useMemo(() => {
    const c: Record<Filtro, number> = {
      todos: rows.length,
      quente: 0,
      morno: 0,
      frio: 0,
      quente_confirmado: 0,
      frio_confirmado: 0,
      sem_analise: 0,
      aguardando_resposta: 0,
      nunca_abordado: 0,
      nunca_abordado_com_whatsapp: 0,
      nunca_abordado_sem_whatsapp: 0,
      aguardando_ele: 0,
      resposta_automatica: 0,
      nunca_respondeu: 0,
      reativar: 0,
      sem_whatsapp: 0,
    };
    for (const row of rows) {
      const t = temperaturaEfetiva(row.lead, row.analysis);
      if (t) c[t] += 1;
      // "Sem análise" continua significando o que a IA ainda não leu, mesmo
      // que o dono já tenha marcado a temperatura à mão.
      if (!row.analysis) c.sem_analise += 1;

      const { estado } = estadoContato(row.lead);
      if (estado === "devo_responder") {
        if (!foraDoDevoResponder(row)) c.aguardando_resposta += 1;
      }
      else if (estado === "nunca_abordado") {
        if (!foraDoNuncaAbordado(row)) c.nunca_abordado += 1;
      }
      else c.aguardando_ele += 1;
      if (nuncaAbordadoComWhatsApp(row)) c.nunca_abordado_com_whatsapp += 1;
      if (nuncaAbordadoSemWhatsApp(row)) c.nunca_abordado_sem_whatsapp += 1;
      if (semWhatsApp(row)) c.sem_whatsapp += 1;
      if (respostaAutomatica(row)) c.resposta_automatica += 1;
      if (nuncaRespondeu(row)) c.nunca_respondeu += 1;
      if (reativar(row)) c.reativar += 1;
    }
    return c;
  }, [rows]);

  const contagemSituacao = useMemo(() => {
    const c: Record<FiltroSituacao, number> = {
      todas: rows.length,
      novo: 0,
      em_conversa: 0,
      cliente: 0,
      inativo: 0,
      descartado: 0,
    };
    for (const row of rows) c[situacaoEfetiva(row.lead, row.rentals)] += 1;
    return c;
  }, [rows]);

  const contagemCanais = useMemo(() => {
    const c = {
      com: 0,
      sem: 0,
      nao_encontrado: 0,
      nao_enviei_ig: 0,
      enviei: 0,
      nao_enviei: 0,
    };
    for (const row of rows) {
      const ig = grupoInstagram(row);
      if (ig) c[ig] += 1;
      if (naoMandeiNoInstagram(row, directFeito)) c.nao_enviei_ig += 1;
      const wa = grupoWhatsApp(row);
      if (wa) c[wa] += 1;
    }
    return c;
  }, [rows, directFeito]);

  // Clicar no chip já ligado desliga o grupo: cada grupo tem o seu "todos"
  // implícito, sem gastar mais dois chips na linha.
  const chipCanal = (
    id: keyof typeof contagemCanais,
    label: string,
    ligado: boolean,
    alternar: () => void,
  ) => (
    <button
      key={id}
      type="button"
      onClick={alternar}
      aria-pressed={ligado}
      className={cn(
        "shrink-0 px-3 py-1.5 text-sm font-medium border whitespace-nowrap transition-colors",
        ligado
          ? "bg-ink text-paper border-ink"
          : "bg-paper text-ink border-line hover:border-ink",
      )}
    >
      {label}
      <span className="ml-1.5 opacity-60">{contagemCanais[id]}</span>
    </button>
  );

  return (
    <div>
      <FilaDoDia fila={fila} rows={rows} limites={limites} />
      <div ref={barra} className="mb-4 space-y-2">
        {/*
          No celular os chips rolam na horizontal em vez de quebrar em três
          linhas — senão o primeiro lead só apareceria abaixo da dobra.
        */}
        <div className="relative flex items-center gap-2 overflow-x-auto -mx-1 px-1 pb-1">
          {FILTROS.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFiltro(f.id)}
              aria-pressed={filtro === f.id}
              className={cn(
                "shrink-0 px-3 py-1.5 text-sm font-medium border whitespace-nowrap transition-colors",
                filtro === f.id
                  ? "bg-ink text-paper border-ink"
                  : "bg-paper text-ink border-line hover:border-ink",
              )}
            >
              {f.label}
              <span className="ml-1.5 opacity-60">{contagem[f.id]}</span>
            </button>
          ))}
        </div>

        {/* Segunda linha: situação. Dimensão independente da temperatura —
            combinar as duas é o que permite "cliente ativo e quente". */}
        <div className="relative flex items-center gap-2 overflow-x-auto -mx-1 px-1 pb-1">
          {FILTROS_SITUACAO.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setSituacao(f.id)}
              aria-pressed={situacao === f.id}
              className={cn(
                "shrink-0 px-3 py-1.5 text-sm font-medium border whitespace-nowrap transition-colors",
                situacao === f.id
                  ? "bg-ink text-paper border-ink"
                  : "bg-paper text-ink border-line hover:border-ink",
              )}
            >
              {f.label}
              <span className="ml-1.5 opacity-60">{contagemSituacao[f.id]}</span>
            </button>
          ))}
        </div>

        {/* Terceira linha: canais. Calculada, combina com as outras duas. */}
        <div className="relative flex items-center gap-2 overflow-x-auto -mx-1 px-1 pb-1">
          {FILTROS_INSTAGRAM.map((f) =>
            chipCanal(f.id, f.label, instagram === f.id, () =>
              setInstagram(instagram === f.id ? "todos" : f.id),
            ),
          )}
          <span aria-hidden className="shrink-0 w-px self-stretch bg-line mx-1" />
          {FILTROS_WHATSAPP.map((f) =>
            chipCanal(f.id, f.label, whatsapp === f.id, () =>
              setWhatsapp(whatsapp === f.id ? "todos" : f.id),
            ),
          )}
        </div>

        <input
          type="search"
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          placeholder="Buscar nome, clínica, cidade, telefone ou @"
          className="w-full px-3 py-2 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none"
        />
      </div>

      {/* Só nos chips de "Nunca abordado": é quem ainda precisa de um canal
          para a primeira mensagem. */}
      {filtro === "nunca_abordado" || filtro === "nunca_abordado_sem_whatsapp" ? (
        <BuscaInstagramLote fila={visiveis} todos={rows} />
      ) : null}

      {visiveis.length === 0 ? (
        <p className="text-muted text-sm py-8 text-center">
          Nenhum lead corresponde a este filtro.
          {algumFiltro ? (
            <>
              {" "}
              <button type="button" onClick={limparFiltros} className="underline hover:text-ink">
                Limpar filtros
              </button>
            </>
          ) : null}
        </p>
      ) : (
        <ul className="space-y-2">
          {visiveis.map((row) => (
            <LeadRow key={row.lead.id} row={row} />
          ))}
        </ul>
      )}
    </div>
  );
}

function LeadRow({ row }: { row: LeadInboxRow }) {
  const { lead, analysis, lastMessage, rentals } = row;
  const temperatura = temperaturaEfetiva(lead, analysis);
  const contato = estadoContato(lead);

  return (
    <li>
      <Link
        href={`/derma-lux/leads/${lead.id}`}
        onClick={() => marcarLeadAbertoDoRadar(lead.id)}
        className="block bg-paper border border-line hover:border-ink transition-colors p-4"
      >
        {/*
          Layout empilhado, e não duas colunas: em 390px a coluna da direita
          espremia o nome a ponto de virar "Clínica B…" e a prévia da mensagem
          a "Ele: Noss…". Aqui cada informação tem a largura inteira.
        */}
        <div className="flex items-baseline justify-between gap-2">
          <span className="font-display text-lg text-ink tracking-tight truncate">
            {leadDisplayName(lead)}
          </span>
          <span className="text-xs text-muted shrink-0">
            {relativeDays(lead.last_message_at)}
          </span>
        </div>

        {analysis?.recommended_action ? (
          <p className="text-sm font-semibold text-accent tracking-tight mt-0.5">
            {ACTION_LABEL[analysis.recommended_action]}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
          {temperatura ? (
            <Badge
              variant={TEMPERATURE_VARIANT[temperatura]}
              className="whitespace-nowrap"
            >
              {/* O ✓ diz que foi o dono quem marcou, não a IA. */}
              {isConfirmada(temperatura) ? "✓ " : ""}
              {TEMPERATURE_LABEL[temperatura]}
            </Badge>
          ) : null}
          {/* Situação marcada pelo dono no lugar da etapa da IA, com ✓ —
              ver o mesmo selo na ficha do lead. */}
          {lead.status ? (
            <Badge variant="neutral" className="whitespace-nowrap">
              ✓ {LEAD_STATUS_LABEL[lead.status]}
            </Badge>
          ) : analysis ? (
            <Badge variant="neutral" className="whitespace-nowrap">
              {STAGE_LABEL[analysis.stage]}
            </Badge>
          ) : (
            <Badge variant="neutral" className="whitespace-nowrap">
              sem análise
            </Badge>
          )}

          {/*
            De quem é a bola. "Nunca abordado" não ganha selo: são a maioria da
            carteira, e um selo repetido em centenas de cards vira ruído — a
            ausência já diz o que é. Saber isso sem abrir a ficha é o ponto:
            abrir um por um é justamente o trabalho que o selo deveria poupar.
          */}
          {contato.estado === "devo_responder" ? (
            <Badge variant="warning" className="whitespace-nowrap">
              {respostaAutomatica(row) ? "resposta automática" : "responder ele"}
            </Badge>
          ) : contato.estado === "aguardando_ele" && contato.canal === "fora" ? (
            <Badge variant="neutral" className="whitespace-nowrap">
              chamado por fora, sem verificação {relativeDays(contato.desde)}
            </Badge>
          ) : contato.estado === "aguardando_ele" && contato.canal ? (
            <Badge variant="success" className="whitespace-nowrap">
              ✓ mandei no {CANAL_LABEL[contato.canal]} {relativeDays(contato.desde)}
            </Badge>
          ) : null}

          {/* Só o negativo ganha selo: é o que muda o que fazer (ligar ou
              ir pelo Instagram), e poupa o toque que terminaria no aviso
              "isn't on WhatsApp". */}
          {temWhatsApp(lead) === false ? (
            <Badge variant="neutral" className="whitespace-nowrap">
              sem WhatsApp
            </Badge>
          ) : null}
          {/* Histórico da agenda no card: é o que diz se um ex-cliente vale a
              ligação, sem abrir a ficha. */}
          {rentals?.ultima ? (
            <Badge variant="neutral" className="whitespace-nowrap">
              alugou {rentals.total}×
              {(daysSince(rentals.ultima) ?? 0) < 0
                ? " · tem locação marcada"
                : ` · última ${relativeDays(rentals.ultima)}`}
            </Badge>
          ) : null}
          {/* Mesmo selo da ficha: o @ salvo depois vence a marca. */}
          {!instagramDoLead(lead) && lead.instagram_nao_encontrado_em ? (
            <Badge variant="warning" className="whitespace-nowrap">
              Instagram não encontrado
            </Badge>
          ) : null}
        </div>

        <p className="text-sm text-muted mt-1.5 truncate">
          {lastMessage ? (
            <>
              <span className="font-medium text-ink/70">
                {lastMessage.direction === "in" ? "Ele: " : "Nós: "}
              </span>
              {messagePreview({ ...lastMessage, caption: null }, 140)}
            </>
          ) : (
            [lead.clinic_name, lead.specialty, lead.city]
              .filter(Boolean)
              .join(" · ") || "Sem conversa registrada"
          )}
        </p>
      </Link>
    </li>
  );
}
