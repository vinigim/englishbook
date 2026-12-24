/**
 * Saída estruturada (`output_config.format`) nos modelos 5.6.
 *
 * O Sonnet 5.6 e o Opus 5.6 podem terminar com
 * `stop_reason: "schema_enforcement_failed"` (HTTP 200) quando não conseguem
 * seguir o schema. A resposta não serve e precisa ser descartada; mandar de
 * novo costuma dar certo. No mesmo caso, `messages.parse()` às vezes nem
 * devolve a mensagem: lança "Failed to parse structured output".
 *
 * Este módulo não importa o SDK, para poder ser testado sozinho
 * (`bun test src/lib/ai/saida-estruturada.test.ts`).
 */

export const FALHA_DE_SCHEMA = "schema_enforcement_failed";

/** Erro que o `parse()` do SDK lança quando o texto não é o JSON do schema. */
export function erroDeParseEstruturado(e: unknown): boolean {
  return e instanceof Error && /Failed to parse structured output/i.test(e.message);
}

export class FalhaDeSchemaError extends Error {
  constructor(etapa: string) {
    super(`${etapa}: o modelo não conseguiu seguir o formato pedido, nem na segunda tentativa`);
    this.name = "FalhaDeSchemaError";
  }
}

/**
 * Faz a chamada e, se ela falhar por causa do schema, repete UMA vez.
 *
 * `aoDescartar` recebe a resposta jogada fora (quando houver), para quem chama
 * somar os tokens dela no custo: a primeira tentativa também é cobrada.
 */
export async function comUmaRepeticaoDeSchema<T extends { stop_reason: string | null }>(
  etapa: string,
  chamar: () => Promise<T>,
  aoDescartar?: (descartada: T) => void,
): Promise<T> {
  for (let tentativa = 1; tentativa <= 2; tentativa += 1) {
    let resposta: T;
    try {
      resposta = await chamar();
    } catch (e) {
      if (erroDeParseEstruturado(e) && tentativa < 2) continue;
      if (erroDeParseEstruturado(e)) throw new FalhaDeSchemaError(etapa);
      throw e;
    }
    if (resposta.stop_reason !== FALHA_DE_SCHEMA) return resposta;
    aoDescartar?.(resposta);
  }
  throw new FalhaDeSchemaError(etapa);
}
