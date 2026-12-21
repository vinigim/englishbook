import type { StatusEnvio } from "./provider";

/**
 * Tiques do WhatsApp, do jeito que a Evolution (Baileys) informa, para o
 * status do Radar. Aceita o nome ("DELIVERY_ACK") ou o número do Baileys
 * (0 = ERROR … 5 = PLAYED). Qualquer outra coisa devolve null: sem
 * informação não é o mesmo que pendente.
 */
export function statusDoWhatsApp(valor: unknown): StatusEnvio | null {
  const nomes = ["ERROR", "PENDING", "SERVER_ACK", "DELIVERY_ACK", "READ", "PLAYED"];
  const v =
    typeof valor === "number" && Number.isInteger(valor)
      ? nomes[valor]
      : typeof valor === "string"
        ? /^\d$/.test(valor)
          ? nomes[Number(valor)]
          : valor.toUpperCase()
        : undefined;
  switch (v) {
    case "ERROR":
      return "falhou";
    case "PENDING":
      return "pendente";
    case "SERVER_ACK":
      return "enviada";
    case "DELIVERY_ACK":
      return "entregue";
    case "READ":
    case "PLAYED":
      return "lida";
    default:
      return null;
  }
}

const ORDEM: Record<StatusEnvio, number> = {
  pendente: 1,
  enviada: 2,
  entregue: 3,
  lida: 4,
  falhou: 0,
};

/**
 * O status mais avançado de uma lista. "Entregue" e "lida" vencem tudo: um ERROR que
 * chega depois de dois tiques é ruído. "Falhou" só vale quando nada mostra
 * que a mensagem saiu do celular.
 */
export function statusMaisAvancado(
  lista: (StatusEnvio | null | undefined)[],
): StatusEnvio | null {
  let melhor: StatusEnvio | null = null;
  for (const s of lista) {
    if (!s) continue;
    if (melhor === null) melhor = s;
    else if (s === "falhou") {
      if (melhor === "pendente") melhor = s;
    } else if (melhor === "falhou") {
      if (s !== "pendente") melhor = s;
    } else if (ORDEM[s] > ORDEM[melhor]) melhor = s;
  }
  return melhor;
}

/** Chegou no aparelho do lead: dois tiques, lida ou não. */
export function confirmouEntrega(status: StatusEnvio | null | undefined): boolean {
  return status === "entregue" || status === "lida";
}

/** O novo status muda o gravado? Nunca volta: entregue não vira enviada. */
export function statusAvanca(atual: StatusEnvio | null, novo: StatusEnvio): boolean {
  if (atual === novo) return false;
  return statusMaisAvancado([atual, novo]) === novo;
}

/** Conta como "mandei": saiu do celular. Sem status (histórico antigo) também conta. */
export function contaComoEnviada(status: StatusEnvio | null | undefined): boolean {
  return status !== "pendente" && status !== "falhou";
}

export const STATUS_ROTULO: Record<StatusEnvio, string> = {
  pendente: "Pendente",
  enviada: "Enviada, sem confirmação de entrega",
  entregue: "Entregue (dois tiques)",
  lida: "Lida (tiques azuis)",
  falhou: "Falhou",
};
