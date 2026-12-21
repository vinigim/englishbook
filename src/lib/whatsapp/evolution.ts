import { timingSafeEqual } from "node:crypto";
import { waPhoneKey } from "@/lib/leads/phone";
import { statusDoWhatsApp, statusMaisAvancado } from "./status";
import {
  isGroupJid,
  isLidJid,
  jidToPhone,
  type LidMapResult,
  type MessagePage,
  type PendingLidMessage,
  toIsoDate,
  type NormalizedMessage,
  type WaChat,
  type WaConnection,
  type WaMessageType,
  type WebhookRequest,
  type WhatsAppProvider,
  type AtualizacaoStatus,
  type StatusEnvio,
  type ResultadoEnvio,
  ErroDeEnvio,
} from "./provider";

/**
 * Adaptador da Evolution API (self-hosted, conexão por QR Code).
 *
 * A Evolution roda num servidor sempre ligado (a Vercel é serverless e não
 * sustenta o socket do WhatsApp), e o app fala com ela por REST.
 *
 * Documentação dos endpoints muda entre versões; o que este arquivo usa:
 *   POST /message/sendText/{instance}
 *   POST /chat/findMessages/{instance}
 *   POST /chat/findChats/{instance}
 *   POST /chat/whatsappNumbers/{instance}
 *   GET  /instance/connectionState/{instance}
 *   GET  /webhook/find/{instance}
 */

type EvolutionConfig = {
  baseUrl: string;
  apiKey: string;
  instance: string;
  webhookSecret: string;
};

function readConfig(): EvolutionConfig {
  const baseUrl = process.env.EVOLUTION_API_URL ?? "";
  const apiKey = process.env.EVOLUTION_API_KEY ?? "";
  const instance = process.env.EVOLUTION_INSTANCE ?? "";
  const webhookSecret = process.env.WHATSAPP_WEBHOOK_SECRET ?? "";

  if (!baseUrl || !apiKey || !instance) {
    throw new Error(
      "Evolution API não configurada: faltam EVOLUTION_API_URL, EVOLUTION_API_KEY ou EVOLUTION_INSTANCE.",
    );
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ""),
    apiKey,
    instance,
    webhookSecret,
  };
}

/** Comparação em tempo constante, tolerante a tamanhos diferentes. */
function secretsMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// ============================================================================
//  Extração do conteúdo (o formato do Baileys, que a Evolution repassa)
// ============================================================================

type EvolutionMessageContent = Record<string, unknown> | null | undefined;

type Extracted = {
  type: WaMessageType;
  body: string | null;
  caption: string | null;
  mediaUrl: string | null;
  mediaMime: string | null;
};

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

function extractContent(message: EvolutionMessageContent): Extracted {
  const empty: Extracted = {
    type: "other",
    body: null,
    caption: null,
    mediaUrl: null,
    mediaMime: null,
  };
  if (!message) return empty;

  // Mensagens encaminhadas/efêmeras vêm embrulhadas numa camada extra.
  const unwrapped =
    obj(obj(message.ephemeralMessage)?.message) ??
    obj(obj(message.viewOnceMessage)?.message) ??
    obj(obj(message.viewOnceMessageV2)?.message) ??
    message;

  const conversation = str(unwrapped.conversation);
  if (conversation) {
    return { ...empty, type: "text", body: conversation };
  }

  const extended = obj(unwrapped.extendedTextMessage);
  if (extended) {
    return { ...empty, type: "text", body: str(extended.text) };
  }

  const media: [string, WaMessageType][] = [
    ["imageMessage", "image"],
    ["audioMessage", "audio"],
    ["videoMessage", "video"],
    ["documentMessage", "document"],
    ["stickerMessage", "sticker"],
  ];

  for (const [key, type] of media) {
    const node = obj(unwrapped[key]);
    if (!node) continue;
    return {
      type,
      // Para documento, o nome do arquivo é a informação útil.
      body: type === "document" ? str(node.fileName) : null,
      caption: str(node.caption),
      mediaUrl: str(node.url) ?? str(node.directPath),
      mediaMime: str(node.mimetype),
    };
  }

  const location = obj(unwrapped.locationMessage);
  if (location) {
    const name = str(location.name) ?? str(location.address);
    return { ...empty, type: "location", body: name };
  }

  const contact =
    obj(unwrapped.contactMessage) ?? obj(unwrapped.contactsArrayMessage);
  if (contact) {
    return { ...empty, type: "contact", body: str(contact.displayName) };
  }

  // Reação fica como "other" com o emoji em body: é o único "other" com texto,
  // e é assim que `ehReacao()` a reconhece na tela e na transcrição da IA.
  const reaction = obj(unwrapped.reactionMessage);
  if (reaction) {
    return { ...empty, type: "other", body: str(reaction.text) };
  }

  return empty;
}

/**
 * Mensagem que só tem LID, guardada para ser resolvida depois.
 *
 * Devolve `null` para o que não é LID: aí o descarte é definitivo.
 */
export function pendenteDeLid(raw: EvolutionRawMessage): PendingLidMessage | null {
  const remoteJid = raw?.key?.remoteJid;
  if (!raw?.key?.id || !remoteJid || !isLidJid(remoteJid)) return null;
  const lid = jidToPhone(remoteJid);
  if (!lid) return null;

  const conteudo = extractContent(raw.message);
  return {
    lid,
    resolver: (phoneE164) => normalizeComTelefone(raw, phoneE164),
    resumo: {
      sentAt: toIsoDate(raw.messageTimestamp),
      fromMe: Boolean(raw.key.fromMe),
      texto: conteudo.body ?? conteudo.caption,
      pushName: str(raw.pushName),
    },
  };
}

export type EvolutionRawMessage = {
  key?: {
    id?: string;
    remoteJid?: string;
    /**
     * O JID alternativo. Quando `remoteJid` é um LID, é aqui que vem o JID de
     * telefone de verdade — e vice-versa. A própria Evolution faz essa troca
     * ao receber mensagem nova (whatsapp.baileys.service.ts), mas NÃO nos
     * registros de chat gravados pela sincronização de histórico, que é de
     * onde o backfill lê.
     */
    remoteJidAlt?: string;
    fromMe?: boolean;
  };
  pushName?: string;
  message?: EvolutionMessageContent;
  messageTimestamp?: number | string;
  messageType?: string;
  /** Status de quando o evento foi gerado ("SERVER_ACK", "DELIVERY_ACK"…). */
  status?: string | number;
  /** Os tiques que chegaram depois, como a Evolution guarda no histórico. */
  MessageUpdate?: { status?: string | number }[];
};

/** O status mais avançado que a mensagem crua conhece. Só para mensagem nossa. */
function statusDaMensagem(raw: EvolutionRawMessage): StatusEnvio | null {
  if (!raw.key?.fromMe) return null;
  const atualizacoes = Array.isArray(raw.MessageUpdate) ? raw.MessageUpdate : [];
  return statusMaisAvancado([
    statusDoWhatsApp(raw.status),
    ...atualizacoes.map((u) => statusDoWhatsApp(u?.status)),
  ]);
}

/**
 * Qual JID identifica o interlocutor.
 *
 * Devolve `null` quando só há LID: melhor não ter lead do que ter um lead com
 * identidade inventada, que nunca se funde com o contato certo.
 */
export function jidDeIdentidade(key: {
  remoteJid?: string;
  remoteJidAlt?: string;
}): string | null {
  const { remoteJid, remoteJidAlt } = key;
  if (!remoteJid) return null;
  if (!isLidJid(remoteJid)) return remoteJid;
  if (remoteJidAlt && !isLidJid(remoteJidAlt)) return remoteJidAlt;
  return null;
}

/**
 * Exportada para que o adaptador de fixtures use exatamente o mesmo parser.
 * Assim, testar com fixture testa o código que roda em produção.
 */
export function normalizeOne(
  raw: EvolutionRawMessage,
): NormalizedMessage | null {
  const id = raw?.key?.id;
  const remoteJid = raw?.key?.remoteJid;
  if (!id || !remoteJid) return null;

  // O chat continua sendo endereçado pelo `remoteJid` original — é por ele que
  // findMessages busca. Só a IDENTIDADE do lead precisa do telefone real.
  const jidIdentidade = jidDeIdentidade(raw.key ?? {});
  if (!jidIdentidade) return null;

  const phoneE164 = jidToPhone(jidIdentidade);
  if (!phoneE164) return null;

  const extracted = extractContent(raw.message);

  return {
    providerMessageId: id,
    chatId: remoteJid,
    phoneE164,
    direction: raw.key?.fromMe ? "out" : "in",
    type: extracted.type,
    body: extracted.body,
    caption: extracted.caption,
    mediaUrl: extracted.mediaUrl,
    mediaMime: extracted.mediaMime,
    pushName: str(raw.pushName),
    isGroup: isGroupJid(remoteJid),
    sentAt: toIsoDate(raw.messageTimestamp),
    status: statusDaMensagem(raw),
    raw,
  };
}

/**
 * Normaliza uma mensagem cujo telefone veio de fora — do mapa LID → telefone,
 * montado a partir de outras mensagens do mesmo LID.
 *
 * Idêntica a `normalizeOne` no resto: mesmo extrator de conteúdo, mesmos
 * campos. Só a identidade do interlocutor entra pronta, em vez de sair do JID.
 *
 * Quem chama garante que `raw.key.id` e `raw.key.remoteJid` existem — sem eles
 * a mensagem nem chega a virar pendente.
 */
export function normalizeComTelefone(
  raw: EvolutionRawMessage,
  phoneE164: string,
): NormalizedMessage {
  const remoteJid = raw.key?.remoteJid ?? "";
  const extracted = extractContent(raw.message);

  return {
    providerMessageId: raw.key?.id ?? "",
    chatId: remoteJid,
    phoneE164,
    direction: raw.key?.fromMe ? "out" : "in",
    type: extracted.type,
    body: extracted.body,
    caption: extracted.caption,
    mediaUrl: extracted.mediaUrl,
    mediaMime: extracted.mediaMime,
    pushName: str(raw.pushName),
    isGroup: isGroupJid(remoteJid),
    sentAt: toIsoDate(raw.messageTimestamp),
    status: statusDaMensagem(raw),
    raw,
  };
}


/**
 * Quantos contatos em LID têm um homônimo EXATO entre os contatos com
 * telefone — e quantos desses cruzamentos são ambíguos.
 *
 * Existe para medir antes de agir. Ligar conversa a lead pelo nome é escrever
 * no CRM do dono, e errar significa colar a conversa de um médico na ficha de
 * outro. Só vale se o cruzamento for praticamente sempre 1-para-1.
 */
function cruzarPorNome(
  contatos: Record<string, unknown>[],
  limit: number,
): {
  map: Record<string, string>;
  lidComNome: number;
  casamentosUnicos: number;
  ambiguos: number;
  semPar: number;
  exemplos: { nome: string; lid: string; telefone: string }[];
  /** Os recusados, com os candidatos — é por aqui que se resolve na mão. */
  naoResolvidos: { nome: string | null; lid: string; motivo: string; candidatos: string[] }[];
} {
  const norm = (v: unknown) =>
    String(v ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  const porNomeTelefone = new Map<string, string[]>();
  for (const c of contatos) {
    const jid = String(c.remoteJid ?? "");
    if (!jid.includes("@s.whatsapp.net")) continue;
    const n = norm(c.pushName);
    if (!n) continue;
    const atual = porNomeTelefone.get(n) ?? [];
    atual.push(jid);
    porNomeTelefone.set(n, atual);
  }

  let lidComNome = 0;
  let casamentosUnicos = 0;
  let ambiguos = 0;
  let semPar = 0;
  const exemplos: { nome: string; lid: string; telefone: string }[] = [];
  const map: Record<string, string> = {};
  const naoResolvidos: {
    nome: string | null;
    lid: string;
    motivo: string;
    candidatos: string[];
  }[] = [];

  for (const c of contatos) {
    const jid = String(c.remoteJid ?? "");
    if (!jid.includes("@lid")) continue;
    const n = norm(c.pushName);
    if (!n) {
      // Contato em LID sem nome: não há por onde cruzar.
      naoResolvidos.push({
        nome: null,
        lid: jid,
        motivo: "sem nome",
        candidatos: [],
      });
      continue;
    }
    lidComNome += 1;

    const candidatos = porNomeTelefone.get(n);
    if (!candidatos) {
      semPar += 1;
      naoResolvidos.push({
        nome: String(c.pushName),
        lid: jid,
        motivo: "sem homônimo com telefone",
        candidatos: [],
      });
    } else if (candidatos.length > 1) {
      ambiguos += 1;
      // O nome está em mais de um telefone. Recusamos de propósito, mas o
      // dono sabe qual é o certo — então mostramos os candidatos.
      naoResolvidos.push({
        nome: String(c.pushName),
        lid: jid,
        motivo: "nome em mais de um telefone",
        candidatos,
      });
    } else {
      casamentosUnicos += 1;
      const lidDigitos = jidToPhone(jid);
      const telefone = jidToPhone(candidatos[0]);
      if (lidDigitos && telefone) map[lidDigitos] = telefone;
      if (exemplos.length < limit) {
        exemplos.push({ nome: String(c.pushName), lid: jid, telefone: candidatos[0] });
      }
    }
  }

  return {
    map,
    lidComNome,
    casamentosUnicos,
    ambiguos,
    semPar,
    exemplos,
    naoResolvidos,
  };
}

/** O campo `data` pode vir como objeto único ou como array, conforme a versão. */
/**
 * Tiques de um evento "messages.update". A Evolution v2 manda
 * `{ keyId, status, fromMe, … }`; versões antigas mandavam
 * `[{ key: { id }, update: { status } }]`. Aceita os dois, um ou vários.
 */
function atualizacoesDe(data: unknown): AtualizacaoStatus[] {
  const lista = Array.isArray(data) ? data : data != null ? [data] : [];
  const saida: AtualizacaoStatus[] = [];
  for (const item of lista) {
    const d = obj(item);
    if (!d) continue;
    const key = obj(d.key);
    const update = obj(d.update);
    const id = str(d.keyId) ?? str(key?.id);
    const fromMe = d.fromMe ?? key?.fromMe;
    // Tique de mensagem recebida (nós lemos a dele) não diz nada sobre envio.
    if (!id || fromMe === false) continue;
    const status = statusDoWhatsApp(d.status ?? update?.status);
    if (status) saida.push({ providerMessageId: id, status });
  }
  return saida;
}

export function asArray(data: unknown): EvolutionRawMessage[] {
  if (Array.isArray(data)) return data as EvolutionRawMessage[];
  if (data && typeof data === "object") return [data as EvolutionRawMessage];
  return [];
}

// ============================================================================
//  Adaptador
// ============================================================================

export function createEvolutionProvider(): WhatsAppProvider {
  // A config é lida a cada chamada, não no topo do módulo: assim uma variável
  // de ambiente faltando não derruba o `npm run build`.
  async function call<T>(
    path: string,
    init?: { method?: string; body?: unknown },
  ): Promise<T> {
    const cfg = readConfig();
    const res = await fetch(`${cfg.baseUrl}${path}`, {
      method: init?.method ?? "GET",
      headers: {
        apikey: cfg.apiKey,
        "content-type": "application/json",
      },
      body: init?.body ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });

    if (!res.ok) {
      const texto = await res.text().catch(() => "");
      throw new Error(
        `Evolution API ${res.status} em ${path}: ${texto.slice(0, 300)}`,
      );
    }
    return (await res.json()) as T;
  }

  /**
   * Uma página de mensagens da instância, da mais recente para a mais antiga.
   *
   * `offset` é o TAMANHO DA PÁGINA na Evolution, não um deslocamento: o
   * handler faz `take: query.offset` e `skip: offset * (page - 1)`. E não
   * existe parâmetro `limit` — mandar um não dá erro, ele simplesmente cai no
   * padrão de 50 mensagens. Era o que limitava o backfill sem nenhum sinal.
   */
  async function buscarPagina(
    page: number,
    pageSize: number,
  ): Promise<MessagePage> {
    const cfg = readConfig();

    type Resposta =
      | EvolutionRawMessage[]
      | { messages?: { records?: EvolutionRawMessage[] } | EvolutionRawMessage[] };

    const data = await call<Resposta>(`/chat/findMessages/${cfg.instance}`, {
      method: "POST",
      body: { page, offset: pageSize },
    });

    let registros: EvolutionRawMessage[] = [];
    if (Array.isArray(data)) {
      registros = data;
    } else if (Array.isArray(data.messages)) {
      registros = data.messages;
    } else if (data.messages?.records) {
      registros = data.messages.records;
    }

    const mensagens: NormalizedMessage[] = [];
    const pendentes: PendingLidMessage[] = [];
    const lidMap: Record<string, string> = {};
    let descartadasOutras = 0;

    for (const raw of registros) {
      const remoteJid = raw?.key?.remoteJid;
      if (!raw?.key?.id || !remoteJid) {
        descartadasOutras += 1;
        continue;
      }

      const m = normalizeOne(raw);
      if (m) {
        mensagens.push(m);
        // Esta chave sabia o telefone. Se o endereçamento é por LID, o par
        // vale para TODAS as outras mensagens do mesmo LID que vierem cruas.
        if (isLidJid(remoteJid)) {
          const lid = jidToPhone(remoteJid);
          if (lid && !lidMap[lid]) lidMap[lid] = m.phoneE164;
        }
        continue;
      }

      // Sobrou o caso do LID sem telefone ao lado. Em vez de descartar, fica
      // pendente: a cópia enriquecida da mesma conversa pode estar em
      // qualquer outra página.
      const pendente = pendenteDeLid(raw);
      if (pendente) {
        pendentes.push(pendente);
        continue;
      }

      descartadasOutras += 1;
    }

    return {
      mensagens,
      brutas: registros.length,
      lidMap,
      pendentes,
      descartadasOutras,
    };
  }

  return {
    id: "evolution",

    verifyWebhook({ url, headers }: WebhookRequest): boolean {
      const cfg = readConfig();
      if (!cfg.webhookSecret) return false;

      // Aceita o segredo no header ou na query: a tela de configuração de
      // webhook da Evolution nem sempre permite header customizado.
      const fornecido =
        headers.get("x-webhook-token") ?? url.searchParams.get("s") ?? "";

      return secretsMatch(fornecido, cfg.webhookSecret);
    },

    eventId(payload: unknown): string | null {
      const p = obj(payload);
      if (!p) return null;

      const evento = str(p.event);
      // Só mensagens interessam. Presença, contatos e afins são ruído.
      // "send.message" é a mensagem enviada pela própria API (o envio pelo
      // Radar): só chega se o evento SEND_MESSAGE estiver ligado no webhook,
      // e é tratada como mensagem nova. O envio já a grava; aqui é reserva.
      if (evento && !evento.startsWith("messages.") && evento !== "send.message") return null;

      // Tique novo (enviada, entregue, falhou): um id por mensagem e status,
      // para o mesmo tique reenviado não ser processado duas vezes.
      if (evento === "messages.update") {
        const tiques = atualizacoesDe(p.data);
        if (tiques.length === 0) return null;
        const chave = tiques.map((t) => `${t.providerMessageId}:${t.status}`).join(",");
        return `upd:${chave.slice(0, 200)}`;
      }

      const mensagens = asArray(p.data);
      const ids = mensagens
        .map((m) => m?.key?.id)
        .filter((id): id is string => Boolean(id));

      if (ids.length === 0) return null;
      // Lote de mensagens: um id composto identifica o lote inteiro.
      return ids.length === 1 ? ids[0] : `batch:${ids.join(",").slice(0, 200)}`;
    },

    statusUpdates(payload: unknown): AtualizacaoStatus[] {
      const p = obj(payload);
      if (!p || str(p.event) !== "messages.update") return [];
      return atualizacoesDe(p.data);
    },

    normalizeInbound(payload: unknown): NormalizedMessage[] {
      const p = obj(payload);
      if (!p) return [];
      // Um tique não é mensagem nova: sem isto, um update que trouxesse `key`
      // poderia ser gravado como mensagem.
      if (str(p.event) === "messages.update") return [];
      return asArray(p.data)
        .map(normalizeOne)
        .filter((m): m is NormalizedMessage => m !== null);
    },

    pendentesInbound(payload: unknown): PendingLidMessage[] {
      const p = obj(payload);
      if (!p) return [];
      return asArray(p.data)
        .filter((raw) => normalizeOne(raw) === null)
        .map(pendenteDeLid)
        .filter((m): m is PendingLidMessage => m !== null);
    },

    async listChats(opts): Promise<WaChat[]> {
      const cfg = readConfig();
      type RawChat = {
        id?: string;
        remoteJid?: string;
        name?: string;
        pushName?: string;
        updatedAt?: string | number;
        lastMessage?: { messageTimestamp?: number | string };
      };

      const data = await call<RawChat[] | { chats?: RawChat[] }>(
        `/chat/findChats/${cfg.instance}`,
        { method: "POST", body: {} },
      );

      const lista = Array.isArray(data) ? data : (data.chats ?? []);
      const limite = opts?.limit ?? lista.length;

      return lista
        .map((c): WaChat | null => {
          const jid = c.remoteJid ?? c.id;
          if (!jid) return null;
          // Chat endereçado por LID não tem telefone aqui. Não inventamos um:
          // o histórico ainda é buscável pelo `chatId`, e cada mensagem traz o
          // `remoteJidAlt` de onde sai a identidade de verdade.
          const phoneE164 = isLidJid(jid) ? null : jidToPhone(jid) || null;
          const ts = c.lastMessage?.messageTimestamp ?? c.updatedAt;
          return {
            chatId: jid,
            phoneE164,
            name: c.name ?? c.pushName ?? null,
            isGroup: isGroupJid(jid),
            lastMessageAt: ts != null ? toIsoDate(ts) : null,
          };
        })
        .filter((c): c is WaChat => c !== null)
        .slice(0, limite);
    },

    async fetchChatHistory(chatId, opts): Promise<NormalizedMessage[]> {
      // ATENÇÃO: o filtro por chat da Evolution v2.3 NÃO funciona. A cláusula
      // é montada como
      //
      //   OR: [ remoteJid ? {...} : {}, remoteJidAlt ? {...} : {} ]
      //
      // e um `{}` dentro de um OR casa com tudo no Prisma. Mandando só o
      // remoteJid, o segundo ramo vira `{}` e o filtro inteiro é anulado: a
      // resposta são as mensagens mais recentes da INSTÂNCIA, não as do chat.
      //
      // Por isso o backfill usa fetchMessagesPage. Isto aqui fica para uso
      // pontual, e filtramos de novo do nosso lado para não devolver mensagem
      // de outra conversa a quem pediu uma.
      const pagina = await buscarPagina(1, opts?.limit ?? 100);
      return pagina.mensagens.filter((m) => m.chatId === chatId);
    },

    fetchMessagesPage({ page, pageSize }) {
      return buscarPagina(page, pageSize);
    },

    /**
     * Envia pela instância conectada.
     *
     * Não usa `call()` porque aqui o tipo de falha decide o que a tela mostra:
     *  - 4xx: a Evolution recusou (número sem WhatsApp, chave ou instância
     *    errada). Nada saiu, dá para corrigir e tentar de novo.
     *  - 5xx, tempo esgotado, rede: NÃO se sabe se saiu. O envio fica
     *    pendente e o reenvio igual é bloqueado até alguém conferir.
     *
     * A chave da API vai só no cabeçalho e nunca entra em mensagem de erro.
     */
    async sendText(phoneE164, text): Promise<ResultadoEnvio> {
      const cfg = readConfig();
      let res: Response;
      try {
        res = await fetch(`${cfg.baseUrl}/message/sendText/${cfg.instance}`, {
          method: "POST",
          headers: { apikey: cfg.apiKey, "content-type": "application/json" },
          body: JSON.stringify({ number: phoneE164, text }),
          cache: "no-store",
          signal: AbortSignal.timeout(25_000),
        });
      } catch (err) {
        const tempo = err instanceof Error && err.name === "TimeoutError";
        throw new ErroDeEnvio(
          tempo
            ? "A Evolution não respondeu em 25 s. A mensagem pode ter saído."
            : "Sem conexão com a Evolution. A mensagem pode ter saído.",
          false,
        );
      }

      if (!res.ok) {
        const corpo = (await res.text().catch(() => "")).slice(0, 300);
        throw new ErroDeEnvio(
          `Evolution respondeu ${res.status}${corpo ? `: ${corpo}` : ""}`,
          res.status >= 400 && res.status < 500,
        );
      }

      const data = (await res.json().catch(() => null)) as EvolutionRawMessage | null;
      const id = data?.key?.id ?? "";
      if (!id) {
        // Resposta 2xx sem id: provavelmente saiu, mas não há como acompanhar.
        throw new ErroDeEnvio("A Evolution aceitou, mas não devolveu o id da mensagem.", false);
      }
      const bruto =
        data?.status == null ? null : String(data.status).toUpperCase();
      return {
        providerMessageId: id,
        status: statusDoWhatsApp(data?.status),
        statusBruto: bruto,
        // A resposta é a própria mensagem no formato do Baileys, com fromMe.
        mensagem: data ? normalizeOne({ ...data, key: { ...data.key, fromMe: true } }) : null,
      };
    },

    async nomesPorLid(): Promise<Record<string, string[]>> {
      const cfg = readConfig();
      const nomes: Record<string, Set<string>> = {};

      for (const rota of ["findContacts", "findChats"] as const) {
        let registros: Record<string, unknown>[] = [];
        try {
          const d = await call<unknown>(`/chat/${rota}/${cfg.instance}`, {
            method: "POST",
            body: {},
          });
          registros = listaDe(d, rota);
        } catch {
          // Uma das duas listas falhar não impede de usar a outra.
          continue;
        }
        for (const r of registros) {
          const jid = str(r.remoteJid) ?? str(r.id) ?? "";
          if (!isLidJid(jid)) continue;
          const lid = jidToPhone(jid);
          if (!lid) continue;
          for (const campo of ["name", "pushName", "verifiedName", "notify"]) {
            const v = str(r[campo]);
            // Sem letra não é nome: nas cópias do histórico vem o próprio LID.
            if (v && /\p{L}/u.test(v)) (nomes[lid] ??= new Set()).add(v.trim());
          }
        }
      }

      return Object.fromEntries(
        Object.entries(nomes).map(([lid, set]) => [lid, Array.from(set)]),
      );
    },

    async fetchLidMap(): Promise<LidMapResult> {
      const cfg = readConfig();
      const d = await call<unknown>(`/chat/findContacts/${cfg.instance}`, {
        method: "POST",
        body: {},
      });
      const arr = Array.isArray(d)
        ? d
        : ((d as Record<string, unknown>)?.findContacts as unknown[]) ?? [];

      const r = cruzarPorNome(arr as Record<string, unknown>[], 0);
      return {
        map: r.map,
        unicos: r.casamentosUnicos,
        ambiguos: r.ambiguos,
        semPar: r.semPar,
      };
    },

    async debugKeySample(limit: number): Promise<unknown[]> {
      const cfg = readConfig();

      type Resposta =
        | Record<string, unknown>[]
        | { messages?: { records?: Record<string, unknown>[] } | Record<string, unknown>[] };

      const data = await call<Resposta>(`/chat/findMessages/${cfg.instance}`, {
        method: "POST",
        body: { page: 1, offset: limit },
      });

      let registros: Record<string, unknown>[] = [];
      if (Array.isArray(data)) {
        registros = data;
      } else if (Array.isArray(data.messages)) {
        registros = data.messages;
      } else if (data.messages?.records) {
        registros = data.messages.records;
      }

      // Só endereçamento. `message` fica de fora de propósito: é lá que mora a
      // conversa, e diagnóstico não precisa dela.
      const chaves = registros.slice(0, limit).map((r) => ({
        key: r.key,
        messageType: r.messageType,
        pushName: r.pushName,
        source: r.source,
        participant: r.participant,
        contextInfoTem: r.contextInfo ? Object.keys(r.contextInfo as object) : null,
      }));

      const lista = async (rota: string): Promise<Record<string, unknown>[]> => {
        const d = await call<unknown>(`/chat/${rota}/${cfg.instance}`, {
          method: "POST",
          body: {},
        });
        const arr = Array.isArray(d)
          ? d
          : ((d as Record<string, unknown>)?.[rota] as unknown[]) ?? [];
        return arr as Record<string, unknown>[];
      };

      /** Quantos registros usam LID e quantos têm telefone de verdade. */
      const composicao = (l: Record<string, unknown>[]) => {
        let lid = 0;
        let telefone = 0;
        let outros = 0;
        let comNome = 0;
        for (const r of l) {
          const j = String(r.remoteJid ?? "");
          if (j.includes("@lid")) lid += 1;
          else if (j.includes("@s.whatsapp.net")) telefone += 1;
          else outros += 1;
          if (r.pushName) comNome += 1;
        }
        return { total: l.length, lid, telefone, outros, comNome };
      };

      let contatos: unknown = null;
      let chats: unknown = null;

      try {
        const c = await lista("findContacts");
        contatos = {
          composicao: composicao(c),
          // Nome é a única ponte possível entre a forma LID e a forma
          // telefone do mesmo contato. Vale ver se os nomes se repetem.
          amostraLid: c.filter((r) => String(r.remoteJid ?? "").includes("@lid"))
            .slice(0, limit)
            .map((r) => ({ remoteJid: r.remoteJid, pushName: r.pushName })),
          amostraTelefone: c
            .filter((r) => String(r.remoteJid ?? "").includes("@s.whatsapp.net"))
            .slice(0, limit)
            .map((r) => ({ remoteJid: r.remoteJid, pushName: r.pushName })),
          cruzamentoPorNome: (() => {
            const r = cruzarPorNome(c, limit);
            return {
              lidComNome: r.lidComNome,
              casamentosUnicos: r.casamentosUnicos,
              ambiguos: r.ambiguos,
              semPar: r.semPar,
              exemplos: r.exemplos,
              // Os recusados por inteiro: são poucos e é por aqui que o dono
              // descobre quem ficou de fora e por quê.
              naoResolvidos: r.naoResolvidos,
            };
          })(),
        };
      } catch (err) {
        contatos = { erro: err instanceof Error ? err.message.slice(0, 200) : "falha" };
      }

      try {
        const ch = await lista("findChats");
        const comLid = ch.filter((r) => String(r.remoteJid ?? "").includes("@lid"));
        chats = {
          composicao: composicao(ch),
          // A aposta: lastMessage é um objeto de mensagem, e mensagem tem
          // key. Se a key do lastMessage de um chat LID trouxer
          // remoteJidAlt, uma chamada resolve os 287 chats de uma vez.
          lastMessageDeChatsLid: comLid.slice(0, limit).map((r) => {
            const lm = r.lastMessage as Record<string, unknown> | undefined;
            return {
              remoteJid: r.remoteJid,
              temLastMessage: Boolean(lm),
              camposLastMessage: lm ? Object.keys(lm) : null,
              key: lm?.key ?? null,
            };
          }),
        };
      } catch (err) {
        chats = { erro: err instanceof Error ? err.message.slice(0, 200) : "falha" };
      }

      return [
        { fonte: "findMessages", amostra: chaves },
        { fonte: "findContacts", ...(contatos as object) },
        { fonte: "findChats", ...(chats as object) },
      ];
    },

    /**
     * `/chat/whatsappNumbers` é o `onWhatsApp` do Baileys: a mesma consulta
     * que o aplicativo faz antes de mostrar "isn't on WhatsApp". A resposta
     * é uma lista `{ exists, jid, number }`.
     *
     * A resposta é casada pelo número, nunca pela posição: a Evolution pode
     * reescrever o celular brasileiro (com e sem o 9º dígito) e a ordem não é
     * garantida. Comparar pela `waPhoneKey`, que ignora o 9º dígito, cobre
     * as duas grafias.
     */
    async checkNumbers(phonesE164) {
      const cfg = readConfig();
      if (phonesE164.length === 0) return {};

      const data = await call<unknown>(`/chat/whatsappNumbers/${cfg.instance}`, {
        method: "POST",
        body: { numbers: phonesE164 },
      });

      const pedidos = new Map(phonesE164.map((p) => [waPhoneKey(p), p]));

      const resultado: Record<string, boolean> = {};
      for (const item of listaDe(data, "numbers")) {
        if (typeof item.exists !== "boolean") continue;
        const candidatos = [str(item.number), str(item.jid)]
          .filter((v): v is string => v !== null)
          .map((v) => waPhoneKey(jidToPhone(v)));
        const pedido = candidatos.map((c) => pedidos.get(c)).find(Boolean);
        if (!pedido) continue;
        // Se duas grafias do mesmo número vierem, basta uma dizer que existe.
        resultado[pedido] = resultado[pedido] === true || item.exists;
      }
      return resultado;
    },

    async webhookConfig() {
      const cfg = readConfig();
      const d = obj(await call<unknown>(`/webhook/find/${cfg.instance}`));
      if (!d) return null;
      // Algumas versões embrulham em { webhook: {...} }.
      const w = obj(d.webhook) ?? d;

      const urlCompleta = str(w.url);
      let url: string | null = null;
      let segredoNaUrl = "";
      if (urlCompleta) {
        try {
          const u = new URL(urlCompleta);
          segredoNaUrl = u.searchParams.get("s") ?? "";
          url = `${u.origin}${u.pathname}`;
        } catch {
          url = urlCompleta.split("?")[0];
        }
      }
      const cabecalhos = obj(w.headers);
      const segredoNoHeader = str(cabecalhos?.["x-webhook-token"]) ?? "";

      return {
        habilitado: w.enabled !== false,
        url,
        eventos: Array.isArray(w.events) ? w.events.map(String) : [],
        porEvento: w.webhookByEvents === true || w.byEvents === true,
        segredoOk:
          secretsMatch(segredoNaUrl, cfg.webhookSecret) ||
          secretsMatch(segredoNoHeader, cfg.webhookSecret),
      };
    },

    async connectionStatus(): Promise<WaConnection> {
      const cfg = readConfig();
      try {
        const data = await call<{ instance?: { state?: string } }>(
          `/instance/connectionState/${cfg.instance}`,
        );
        const state = data?.instance?.state ?? "desconhecido";
        return { connected: state === "open", label: state };
      } catch (err) {
        return {
          connected: false,
          label: err instanceof Error ? err.message : "erro",
        };
      }
    },
  };
}

// ============================================================================
//  Envelope das listas
// ============================================================================

function listaDe(d: unknown, rota: string): Record<string, unknown>[] {
  if (Array.isArray(d)) return d as Record<string, unknown>[];
  const o = obj(d);
  // A Evolution muda o envelope conforme a rota e a versão: a lista pode vir
  // na chave da rota, em `records` ou em `messages.records`.
  const candidatos = [o?.[rota], o?.records, obj(o?.messages)?.records, o?.messages];
  const lista = candidatos.find(Array.isArray);
  return (lista as Record<string, unknown>[] | undefined) ?? [];
}
