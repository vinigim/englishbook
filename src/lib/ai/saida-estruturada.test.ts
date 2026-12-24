/**
 * Repetição da saída estruturada nos modelos 5.6. Não chama a API.
 *
 * Rodar: `bun test src/lib/ai/saida-estruturada.test.ts`
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  FALHA_DE_SCHEMA,
  FalhaDeSchemaError,
  comUmaRepeticaoDeSchema,
} from "./saida-estruturada";

type Resp = { stop_reason: string | null; id: number };

function roteiro(...passos: (Resp | Error)[]) {
  let i = 0;
  const chamar = async () => {
    const p = passos[i++];
    if (p instanceof Error) throw p;
    return p;
  };
  return { chamar, chamadas: () => i };
}

const ERRO_PARSE = new Error("Failed to parse structured output: SyntaxError");

describe("comUmaRepeticaoDeSchema", () => {
  test("resposta boa na primeira: uma chamada só", async () => {
    const r = roteiro({ stop_reason: "end_turn", id: 1 });
    const out = await comUmaRepeticaoDeSchema("teste", r.chamar);
    assert.equal(out.id, 1);
    assert.equal(r.chamadas(), 1);
  });

  test("schema_enforcement_failed e depois ok: repete e soma a descartada", async () => {
    const r = roteiro({ stop_reason: FALHA_DE_SCHEMA, id: 1 }, { stop_reason: "end_turn", id: 2 });
    const descartadas: number[] = [];
    const out = await comUmaRepeticaoDeSchema("teste", r.chamar, (d) => descartadas.push(d.id));
    assert.equal(out.id, 2);
    assert.deepEqual(descartadas, [1]);
    assert.equal(r.chamadas(), 2);
  });

  test("erro de parse do SDK e depois ok: repete", async () => {
    const r = roteiro(ERRO_PARSE, { stop_reason: "end_turn", id: 2 });
    const out = await comUmaRepeticaoDeSchema("teste", r.chamar);
    assert.equal(out.id, 2);
  });

  test("falha duas vezes: desiste com erro claro, sem terceira chamada", async () => {
    const r = roteiro(
      { stop_reason: FALHA_DE_SCHEMA, id: 1 },
      { stop_reason: FALHA_DE_SCHEMA, id: 2 },
      { stop_reason: "end_turn", id: 3 },
    );
    await assert.rejects(comUmaRepeticaoDeSchema("redação", r.chamar), FalhaDeSchemaError);
    assert.equal(r.chamadas(), 2);
  });

  test("outros erros (rede, 429) passam direto, sem repetir", async () => {
    const r = roteiro(new Error("429 rate limit"), { stop_reason: "end_turn", id: 2 });
    await assert.rejects(comUmaRepeticaoDeSchema("teste", r.chamar), /429/);
    assert.equal(r.chamadas(), 1);
  });

  test("recusa e max_tokens voltam como estão, para o chamador tratar", async () => {
    const r = roteiro({ stop_reason: "refusal", id: 1 });
    const out = await comUmaRepeticaoDeSchema("teste", r.chamar);
    assert.equal(out.stop_reason, "refusal");
    assert.equal(r.chamadas(), 1);
  });
});
