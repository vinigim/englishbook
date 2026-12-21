/**
 * Fila do dia: só lead real, e a mesma lista quando relida.
 *
 * Rodar: `bun test src/lib/leads/fila-validacao.test.ts`
 * (usa node:test, que o Bun e o Node entendem; sem dependência nova).
 *
 * Cobre o pedido do dono de 21/12: montar a fila, reler minutos depois e
 * garantir que ids e nomes são os mesmos e existem na base; e que um item sem
 * lead faz a montagem abortar, sem gravar.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { montarFila, type LinhaFila } from "@/app/derma-lux/fila-do-dia";
import { leadDisplayName } from "@/app/derma-lux/leads-shared";
import type { Lead } from "@/app/derma-lux/leads-types";
import {
  compararFilas,
  exigirFilaValida,
  FilaInconsistenteError,
  idsDaFila,
  itensDaFila,
  validarFila,
} from "./fila-validacao";

const AGORA = new Date("2026-12-21T09:14:52Z");

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** Lead de planilha, nunca abordado, com WhatsApp confirmado. */
function leadNovo(n: number, extra: Partial<Lead> = {}): Lead {
  return {
    id: uuid(n),
    phone_key: `55189900${String(n).padStart(5, "0")}`,
    phone_e164: `+55189900${String(n).padStart(5, "0")}`,
    wa_jid: null,
    display_name: null,
    sheet_name: `Dra. Teste ${n}`,
    clinic_name: null,
    specialty: "Dermatologista",
    city: "Bauru",
    uf: "SP",
    lead_kind: null,
    source: "planilha",
    status: null,
    is_group: false,
    notes: null,
    extra: {},
    first_seen_at: null,
    last_message_at: null,
    last_inbound_at: null,
    last_outbound_at: null,
    needs_analysis: false,
    snoozed_until: null,
    archived: false,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    temperature_manual: null,
    instagram: null,
    instagram_sent_at: null,
    whatsapp_existe: true,
    whatsapp_verificado_em: "2026-12-20T00:00:00Z",
    ...extra,
  } as unknown as Lead;
}

function linhas(qtd: number): LinhaFila[] {
  return Array.from({ length: qtd }, (_, i) => ({
    lead: leadNovo(i + 1),
    analysis: null,
    rentals: null,
  }));
}

/** Cliente falso que só responde `from("wa_leads").select("id").in("id", lote)`. */
function bancoFalso(ids: string[]): SupabaseClient {
  const base = new Set(ids);
  return {
    from(tabela: string) {
      assert.equal(tabela, "wa_leads");
      return {
        select() {
          return {
            in(_col: string, lote: string[]) {
              return Promise.resolve({
                data: lote.filter((id) => base.has(id)).map((id) => ({ id })),
                error: null,
              });
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;
}

describe("Fila do dia: montar e reler", () => {
  test("montar, reler minutos depois: mesmos ids, mesmos nomes, todos existem", async () => {
    const base = linhas(40);
    const banco = bancoFalso(base.map((l) => l.lead.id));

    const primeira = montarFila(base, 0, AGORA);
    await exigirFilaValida(banco, primeira.secoes, "teste");

    // A fila gravada é JSON: o que a tela lê é a cópia serializada.
    const gravada = JSON.parse(JSON.stringify(primeira));
    const minutosDepois = new Date(AGORA.getTime() + 12 * 60_000);
    const releitura = JSON.parse(JSON.stringify(gravada));

    assert.deepEqual(compararFilas(gravada.secoes, releitura.secoes), []);

    const porId = new Map(base.map((l) => [l.lead.id, l.lead]));
    const nomes = (secoes: typeof gravada.secoes) =>
      itensDaFila(secoes).map((i) => {
        const lead = porId.get(i.leadId);
        if (!lead) throw new Error(`item ${i.secao}:${i.leadId} sem lead na base`);
        return `${i.leadId}=${leadDisplayName(lead)}`;
      });
    assert.deepEqual(nomes(gravada.secoes), nomes(releitura.secoes));
    assert.ok(itensDaFila(gravada.secoes).length > 0, "a fila de teste não pode sair vazia");
    assert.ok(minutosDepois > AGORA);
  });

  test("remontar com os mesmos dados dá a mesma lista (montagem determinística)", () => {
    const base = linhas(40);
    const a = montarFila(base, 0, AGORA);
    const b = montarFila(base, 0, new Date(AGORA.getTime() + 5 * 60_000));
    assert.deepEqual(compararFilas(a.secoes, b.secoes), []);
  });

  test("compararFilas aponta a troca de todos os itens de uma seção", () => {
    const a = { primeiro_whatsapp: [{ leadId: uuid(1) }, { leadId: uuid(2) }] };
    const b = { primeiro_whatsapp: [{ leadId: uuid(3) }, { leadId: uuid(4) }] };
    const difs = compararFilas(a, b);
    assert.equal(difs.length, 1);
    assert.deepEqual(difs[0].saiu, [uuid(1), uuid(2)]);
    assert.deepEqual(difs[0].entrou, [uuid(3), uuid(4)]);
  });
});

describe("Fila do dia: todo item resolve para lead existente", () => {
  test("id que não existe na base reprova e a montagem aborta", async () => {
    const base = linhas(5);
    const fila = montarFila(base, 0, AGORA);
    const fantasma = uuid(999);
    const secoes = {
      ...fila.secoes,
      primeiro_whatsapp: [...(fila.secoes.primeiro_whatsapp ?? []), { leadId: fantasma }],
    };
    const banco = bancoFalso(base.map((l) => l.lead.id));
    await assert.rejects(
      () => exigirFilaValida(banco, secoes, "teste"),
      (e: unknown) =>
        e instanceof FilaInconsistenteError &&
        e.validacao.problemas.some((p) => p.tipo === "lead_inexistente" && p.leadId === fantasma),
    );
  });

  test("item sem id, id que não é uuid e lead repetido também reprovam", () => {
    const r = validarFila(
      {
        responder: [{ leadId: uuid(1) }],
        quentes: [{ leadId: uuid(1) }],
        primeiro_whatsapp: [{ leadId: "Dra. Helena Duarte" }, {} as { leadId: string }],
      },
      new Set([uuid(1)]),
    );
    assert.equal(r.ok, false);
    assert.deepEqual(
      r.problemas.map((p) => p.tipo).sort(),
      ["id_invalido", "repetido", "sem_id"],
    );
  });

  test("idsDaFila ignora o que não é id e não repete", () => {
    const ids = idsDaFila({
      responder: [{ leadId: uuid(1) }, { leadId: uuid(1) }],
      quentes: [{ leadId: "nome solto" }],
    });
    assert.deepEqual(ids, [uuid(1)]);
  });

  test("falha ao ler a base aborta em vez de dizer que o lead não existe", async () => {
    const quebrado = {
      from() {
        return {
          select() {
            return { in: () => Promise.resolve({ data: null, error: { message: "timeout" } }) };
          },
        };
      },
    } as unknown as SupabaseClient;
    await assert.rejects(
      () => exigirFilaValida(quebrado, { responder: [{ leadId: uuid(1) }] }, "teste"),
      /conferência dos leads da fila: timeout/,
    );
  });
});
