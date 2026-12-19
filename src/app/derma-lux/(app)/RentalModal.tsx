"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { Equipment, FormaPagamento, HistoricoLocacao, Rental, StatusPagamento } from "../types";
import {
  FORMAS_PAGAMENTO,
  FORMA_PAGAMENTO_LABEL,
  STATUS_PAGAMENTO,
  STATUS_PAGAMENTO_LABEL,
} from "../types";
import {
  checkConflict,
  minutes,
  parseBRL,
  fmtBRL,
  fmtDataCurta,
  historicoFrete,
  type FreteAnterior,
} from "../shared";
import { getHistoricoLocacao, saveRental } from "../actions";
import { BLOCOS_CO2, blocoParaDuracao } from "@/lib/leads/tabela-precos";

export type RentalPrefill = {
  date?: string;
  equip_id?: string;
  start_time?: string;
  end_time?: string;
};

type Props = {
  open: boolean;
  onClose: () => void;
  equipment: Equipment[];
  rentals: Rental[];
  initial?: Rental | null;
  prefill?: RentalPrefill;
};

type FormState = {
  client: string;
  address: string;
  phone: string;
  equip_id: string;
  date: string;
  start_time: string;
  end_time: string;
  price: string;
  freight_price: string;
  technique_price: string;
  notes: string;
  specialty: string;
  tips_used: string;
  sterilized: "" | "sim" | "nao";
  specialized_technique: "" | "sim" | "nao";
  freddo: "" | "sim" | "nao";
  freddo_price: string;
  forma_pagamento: string;
  status_pagamento: string;
  pago_em: string;
};

/** Valor sugerido ao marcar o Freddo; dá para mudar em cada aluguel. */
const FREDDO_PRECO_PADRAO = "250,00";

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

function buildInitial(
  equipment: Equipment[],
  initial?: Rental | null,
  prefill?: RentalPrefill
): FormState {
  if (initial) {
    return {
      client: initial.client,
      address: initial.address,
      phone: initial.phone ?? "",
      equip_id: initial.equip_id ?? "",
      date: initial.date,
      start_time: initial.start_time,
      end_time: initial.end_time,
      price: initial.price != null ? String(initial.price).replace(".", ",") : "",
      freight_price:
        initial.freight_price != null
          ? String(initial.freight_price).replace(".", ",")
          : "",
      technique_price:
        initial.technique_price != null
          ? String(initial.technique_price).replace(".", ",")
          : "",
      notes: initial.notes ?? "",
      specialty: initial.specialty ?? "",
      tips_used: initial.tips_used ?? "",
      sterilized:
        initial.sterilized === true
          ? "sim"
          : initial.sterilized === false
          ? "nao"
          : "",
      specialized_technique:
        initial.specialized_technique === true
          ? "sim"
          : initial.specialized_technique === false
          ? "nao"
          : "",
      freddo:
        initial.freddo === true ? "sim" : initial.freddo === false ? "nao" : "",
      freddo_price:
        initial.freddo_price != null
          ? initial.freddo_price.toFixed(2).replace(".", ",")
          : "",
      forma_pagamento: initial.forma_pagamento ?? "",
      status_pagamento: initial.status_pagamento ?? "",
      pago_em: initial.pago_em ?? "",
    };
  }
  return {
    client: "",
    address: "",
    phone: "",
    equip_id: prefill?.equip_id ?? equipment[0]?.id ?? "",
    date: prefill?.date ?? todayStr(),
    start_time: prefill?.start_time ?? "",
    end_time: prefill?.end_time ?? "",
    price: "",
    freight_price: "",
    technique_price: "",
    notes: "",
    specialty: "",
    tips_used: "",
    sterilized: "",
    specialized_technique: "",
    freddo: "",
    freddo_price: "",
    forma_pagamento: "",
    status_pagamento: "",
    pago_em: "",
  };
}

/**
 * Regra do dono (19/12): a locação é gravada em horas cheias desde o início.
 * Pediu 8h30–10h? Grava 8h30–10h30. Devolve o término arredondado para cima,
 * ou o mesmo término quando a duração já é de horas inteiras.
 */
export function terminoEmHorasCheias(inicio: string, termino: string): string {
  const ini = minutes(inicio);
  const fim = minutes(termino);
  if (!(fim > ini)) return termino;
  const horas = Math.ceil((fim - ini) / 60);
  const novo = Math.min(ini + horas * 60, 23 * 60 + 59);
  return `${String(Math.floor(novo / 60)).padStart(2, "0")}:${String(novo % 60).padStart(2, "0")}`;
}

export function RentalModal({
  open,
  onClose,
  equipment,
  rentals,
  initial,
  prefill,
}: Props) {
  const router = useRouter();
  const [form, setForm] = useState<FormState>(() =>
    buildInitial(equipment, initial, prefill)
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [canPickContact, setCanPickContact] = useState(false);

  useEffect(() => {
    setCanPickContact(
      typeof navigator !== "undefined" &&
        "contacts" in navigator &&
        "ContactsManager" in window
    );
  }, []);

  useEffect(() => {
    if (open) {
      setForm(buildInitial(equipment, initial, prefill));
      setError(null);
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial, prefill]);

  // Lista de clientes que já alugaram (dados do aluguel mais recente de cada um)
  const pastClients = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        client: string;
        specialty: string;
        address: string;
        phone: string;
      }
    >();
    const sorted = [...rentals].sort((a, b) => a.date.localeCompare(b.date));
    for (const r of sorted) {
      const name = r.client?.trim();
      if (!name) continue;
      map.set(name.toLowerCase(), {
        key: name.toLowerCase(),
        client: name,
        specialty: r.specialty ?? "",
        address: r.address ?? "",
        phone: r.phone ?? "",
      });
    }
    return [...map.values()].sort((a, b) =>
      a.client.localeCompare(b.client, "pt-BR")
    );
  }, [rentals]);

  function applyPastClient(key: string) {
    const c = pastClients.find((p) => p.key === key);
    if (!c) return;
    setForm((f) => ({
      ...f,
      client: c.client,
      specialty: c.specialty,
      address: c.address,
      phone: c.phone,
    }));
  }

  async function pickContact() {
    try {
      const nav = navigator as Navigator & {
        contacts?: {
          select: (
            props: string[],
            opts?: { multiple?: boolean }
          ) => Promise<Array<{ tel?: string[]; name?: string[] }>>;
        };
      };
      if (!nav.contacts) return;
      const result = await nav.contacts.select(["tel", "name"], {
        multiple: false,
      });
      const c = result?.[0];
      if (!c) return;
      const tel = c.tel?.[0] ?? "";
      const name = c.name?.[0] ?? "";
      setForm((f) => ({
        ...f,
        phone: tel || f.phone,
        client: f.client || name,
      }));
    } catch {
      // usuário cancelou ou navegador não suporta — ignora
    }
  }

  const fretes = useMemo(
    () =>
      historicoFrete(rentals, {
        id: initial?.id,
        client: form.client,
        address: form.address,
        city: initial && form.address === initial.address ? initial.city : null,
      }),
    [rentals, initial, form.client, form.address]
  );

  if (!open) return null;

  const set = (k: keyof FormState, v: string) =>
    setForm((f) => ({ ...f, [k]: v }));

  const conflict =
    form.equip_id &&
    form.date &&
    form.start_time &&
    form.end_time &&
    minutes(form.end_time) > minutes(form.start_time) &&
    checkConflict(
      rentals,
      form.equip_id,
      form.date,
      form.start_time,
      form.end_time,
      initial?.id
    );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (minutes(form.end_time) <= minutes(form.start_time)) {
      setError("O horário de término deve ser depois do início.");
      return;
    }
    if (
      conflict &&
      !confirm(
        "Este horário conflita com outro aluguel do mesmo equipamento. Deseja salvar mesmo assim?"
      )
    ) {
      return;
    }

    // Horas cheias: ajusta o término antes de gravar, e a tela mostra o novo.
    const terminoCheio = terminoEmHorasCheias(form.start_time, form.end_time);
    if (terminoCheio !== form.end_time) {
      setForm((f) => ({ ...f, end_time: terminoCheio }));
    }

    setSaving(true);
    const res = await saveRental({
      id: initial?.id ?? null,
      client: form.client,
      address: form.address,
      phone: form.phone,
      equip_id: form.equip_id,
      date: form.date,
      start_time: form.start_time,
      end_time: terminoCheio,
      price: parseBRL(form.price),
      freight_price: parseBRL(form.freight_price),
      technique_price:
        form.specialized_technique === "sim"
          ? parseBRL(form.technique_price)
          : null,
      notes: form.notes,
      specialty: form.specialty,
      tips_used: form.tips_used,
      sterilized:
        form.sterilized === "sim"
          ? true
          : form.sterilized === "nao"
          ? false
          : null,
      specialized_technique:
        form.specialized_technique === "sim"
          ? true
          : form.specialized_technique === "nao"
          ? false
          : null,
      freddo:
        form.freddo === "sim" ? true : form.freddo === "nao" ? false : null,
      freddo_price:
        form.freddo === "sim" ? parseBRL(form.freddo_price) : null,
      forma_pagamento: form.forma_pagamento || null,
      status_pagamento: form.status_pagamento || null,
      pago_em: form.status_pagamento === "pago" ? form.pago_em || null : null,
    });
    setSaving(false);

    if (!res.ok) {
      setError(res.error ?? "Não foi possível salvar.");
      return;
    }
    router.refresh();
    onClose();
  }

  const priceNumber = parseBRL(form.price);

  return (
    <div
      className="fixed inset-0 z-50 bg-ink/50 flex items-start justify-center p-4 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-paper border border-line shadow-[6px_6px_0_0_rgba(26,26,26,0.12)] w-full max-w-xl p-6 mt-8">
        <h2 className="font-display text-2xl tracking-tight mb-1">
          {initial ? "Editar aluguel" : "Novo aluguel"}
        </h2>
        <p className="text-sm text-muted mb-5">
          Preencha os dados do aluguel do laser.
        </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          {pastClients.length > 0 ? (
            <Field label="Cliente que já alugou (reutilizar dados)">
              <select
                className={inputCls}
                value=""
                onChange={(e) => applyPastClient(e.target.value)}
              >
                <option value="">— selecionar cliente anterior —</option>
                {pastClients.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.client}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          <Field label="Nome do cliente *">
            <input
              className={inputCls}
              required
              autoComplete="name"
              value={form.client}
              onChange={(e) => set("client", e.target.value)}
              placeholder="Dr. João Silva / Clínica Estética…"
            />
          </Field>

          <Field label="Especialidade">
            <input
              className={inputCls}
              value={form.specialty}
              onChange={(e) => set("specialty", e.target.value)}
              placeholder="Ex.: Dermatologia, Oftalmologia…"
            />
          </Field>

          <Field label="Endereço *">
            <input
              className={inputCls}
              required
              autoComplete="street-address"
              value={form.address}
              onChange={(e) => set("address", e.target.value)}
              placeholder="Rua, número, bairro, cidade"
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Telefone / contato">
              <input
                className={inputCls}
                type="tel"
                autoComplete="tel"
                value={form.phone}
                onChange={(e) => set("phone", e.target.value)}
                placeholder="(11) 99999-9999"
              />
              {canPickContact ? (
                <button
                  type="button"
                  onClick={pickContact}
                  className="mt-1.5 text-sm text-accent underline"
                >
                  📇 Importar do contato
                </button>
              ) : null}
            </Field>
            <Field label="Equipamento (laser) *">
              <select
                className={inputCls}
                required
                value={form.equip_id}
                onChange={(e) => set("equip_id", e.target.value)}
              >
                {equipment.map((eq) => (
                  <option key={eq.id} value={eq.id}>
                    {eq.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Data *">
              <input
                type="date"
                className={inputCls}
                required
                value={form.date}
                onChange={(e) => set("date", e.target.value)}
              />
            </Field>
            <Field label="Início *">
              <input
                type="time"
                className={inputCls}
                required
                value={form.start_time}
                onChange={(e) => set("start_time", e.target.value)}
              />
            </Field>
            <Field label="Término *">
              <input
                type="time"
                className={inputCls}
                required
                value={form.end_time}
                onChange={(e) => set("end_time", e.target.value)}
              />
              {form.start_time &&
              form.end_time &&
              terminoEmHorasCheias(form.start_time, form.end_time) !== form.end_time ? (
                <p className="text-xs text-muted mt-1">
                  Grava em horas cheias: até{" "}
                  {terminoEmHorasCheias(form.start_time, form.end_time)}
                </p>
              ) : null}
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Valor do aluguel (R$)">
              <input
                className={inputCls}
                inputMode="decimal"
                value={form.price}
                onChange={(e) => set("price", e.target.value)}
                placeholder="Ex.: 850,00"
              />
              {priceNumber != null ? (
                <p className="text-xs text-muted mt-1">{fmtBRL(priceNumber)}</p>
              ) : null}
            </Field>
            <Field label="Valor do frete (R$)">
              <input
                className={inputCls}
                inputMode="decimal"
                value={form.freight_price}
                onChange={(e) => set("freight_price", e.target.value)}
                placeholder="Ex.: 120,00 · 0 = isento"
              />
            </Field>
          </div>

          <TabelaDePrecos
            duracaoMin={
              form.start_time && form.end_time
                ? minutes(form.end_time) - minutes(form.start_time)
                : 0
            }
            valorAtual={priceNumber}
            onUsar={(v) => set("price", v)}
          />

          {fretes.cliente.length > 0 || fretes.naCidade.length > 0 ? (
            <div className="border border-dashed border-line bg-line/25 px-3 py-2.5 text-sm space-y-2">
              <p className="font-medium">🚚 Fretes anteriores</p>
              {fretes.cliente.length > 0 ? (
                <ListaFretes
                  titulo={form.client.trim()}
                  itens={fretes.cliente}
                  mostrarCliente={false}
                  onUsar={(v) => set("freight_price", v)}
                />
              ) : null}
              {fretes.naCidade.length > 0 ? (
                <ListaFretes
                  titulo={`${fretes.cliente.length > 0 ? "Outros clientes em " : ""}${
                    fretes.cidade ?? ""
                  }`}
                  itens={fretes.naCidade}
                  mostrarCliente
                  onUsar={(v) => set("freight_price", v)}
                />
              ) : null}
            </div>
          ) : null}

          <Field label="Ponteiras utilizadas">
            <input
              className={inputCls}
              value={form.tips_used}
              onChange={(e) => set("tips_used", e.target.value)}
              placeholder="Ex.: Ponteira 15mm, 7mm…"
            />
          </Field>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Esterilização">
              <select
                className={inputCls}
                value={form.sterilized}
                onChange={(e) => set("sterilized", e.target.value)}
              >
                <option value="">— selecione —</option>
                <option value="sim">Sim</option>
                <option value="nao">Não</option>
              </select>
            </Field>
            <Field label="Técnica especializada">
              <select
                className={inputCls}
                value={form.specialized_technique}
                onChange={(e) => set("specialized_technique", e.target.value)}
              >
                <option value="">— selecione —</option>
                <option value="sim">Sim</option>
                <option value="nao">Não</option>
              </select>
            </Field>
          </div>

          {form.specialized_technique === "sim" ? (
            <Field label="Valor da técnica especializada (R$)">
              <input
                className={inputCls}
                inputMode="decimal"
                value={form.technique_price}
                onChange={(e) => set("technique_price", e.target.value)}
                placeholder="Ex.: 300,00"
              />
            </Field>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Resfriador Freddo">
              <select
                className={inputCls}
                value={form.freddo}
                onChange={(e) => {
                  const v = e.target.value as FormState["freddo"];
                  setForm((f) => ({
                    ...f,
                    freddo: v,
                    freddo_price:
                      v === "sim" && !f.freddo_price
                        ? FREDDO_PRECO_PADRAO
                        : f.freddo_price,
                  }));
                }}
              >
                <option value="">— selecione —</option>
                <option value="sim">Sim</option>
                <option value="nao">Não</option>
              </select>
            </Field>
            {form.freddo === "sim" ? (
              <Field label="Valor do Freddo (R$)">
                <input
                  className={inputCls}
                  inputMode="decimal"
                  value={form.freddo_price}
                  onChange={(e) => set("freddo_price", e.target.value)}
                  placeholder="Ex.: 250,00"
                />
              </Field>
            ) : null}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Forma de pagamento">
              <select
                className={inputCls}
                value={form.forma_pagamento}
                onChange={(e) => set("forma_pagamento", e.target.value)}
              >
                <option value="">— selecione —</option>
                {FORMAS_PAGAMENTO.map((f) => (
                  <option key={f} value={f}>
                    {FORMA_PAGAMENTO_LABEL[f]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Pagamento">
              <select
                className={inputCls}
                value={form.status_pagamento}
                onChange={(e) => set("status_pagamento", e.target.value)}
              >
                <option value="">— selecione —</option>
                {STATUS_PAGAMENTO.map((st) => (
                  <option key={st} value={st}>
                    {STATUS_PAGAMENTO_LABEL[st]}
                  </option>
                ))}
              </select>
            </Field>
            {form.status_pagamento === "pago" ? (
              <Field label="Pago em">
                <input
                  type="date"
                  className={inputCls}
                  value={form.pago_em}
                  onChange={(e) => set("pago_em", e.target.value)}
                />
              </Field>
            ) : null}
          </div>

          <Field label="Observações">
            <input
              className={inputCls}
              value={form.notes}
              onChange={(e) => set("notes", e.target.value)}
              placeholder="Opcional"
            />
          </Field>

          {conflict ? (
            <p className="text-sm text-accent font-medium">
              ⚠️ Atenção: este horário conflita com outro aluguel deste equipamento.
            </p>
          ) : null}

          {initial?.id && open ? (
            <HistoricoDaLocacao rentalId={initial.id} equipment={equipment} />
          ) : null}

          {error ? (
            <p className="text-sm text-accent font-medium">{error}</p>
          ) : null}

          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="h-11 px-5 text-ink hover:bg-line transition-colors font-medium"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-11 px-6 bg-ink text-paper font-medium hover:bg-accent transition-colors disabled:bg-muted inline-flex items-center gap-2"
            >
              {saving ? (
                <span className="inline-block w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin" />
              ) : null}
              Salvar aluguel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Nome de cada campo de `rentals` no histórico, na ordem em que aparece. */
const CAMPOS_HISTORICO: Record<string, string> = {
  price: "Valor do aluguel",
  date: "Data",
  start_time: "Início",
  end_time: "Término",
  freight_price: "Frete",
  technique_price: "Valor da técnica",
  specialized_technique: "Técnica especializada",
  freddo: "Freddo",
  freddo_price: "Valor do Freddo",
  client: "Cliente",
  equip_id: "Equipamento",
  address: "Endereço",
  phone: "Telefone",
  specialty: "Especialidade",
  tips_used: "Ponteiras",
  sterilized: "Esterilizado",
  notes: "Observações",
  wa_lead_id: "Lead do Radar",
  forma_pagamento: "Forma de pagamento",
  status_pagamento: "Pagamento",
  pago_em: "Pago em",
};

const CAMPOS_VALOR = new Set(["price", "freight_price", "technique_price", "freddo_price"]);

function valorHistorico(campo: string, v: unknown, equipment: Equipment[]): string {
  if (v === null || v === undefined || v === "") return "vazio";
  if (CAMPOS_VALOR.has(campo)) {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? fmtBRL(n) : String(v);
  }
  if (campo === "start_time" || campo === "end_time") return String(v).slice(0, 5);
  if (campo === "date" || campo === "pago_em") return fmtDataCurta(String(v));
  if (campo === "forma_pagamento") return FORMA_PAGAMENTO_LABEL[v as FormaPagamento] ?? String(v);
  if (campo === "status_pagamento") return STATUS_PAGAMENTO_LABEL[v as StatusPagamento] ?? String(v);
  if (typeof v === "boolean") return v ? "sim" : "não";
  if (campo === "equip_id") return equipment.find((e) => e.id === v)?.name ?? "outro equipamento";
  if (campo === "wa_lead_id") return "vinculado";
  return String(v);
}

function quandoHistorico(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Quem mudou o quê, e quando, nesta locação (0038). Cada alteração mostra o
 * valor de antes e o de depois. O que foi alterado antes da migração não tem
 * registro, e o aviso diz isso em vez de sugerir que nada mudou.
 */
function HistoricoDaLocacao({
  rentalId,
  equipment,
}: {
  rentalId: string;
  equipment: Equipment[];
}) {
  const [itens, setItens] = useState<HistoricoLocacao[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setItens(null);
    setErro(null);
    getHistoricoLocacao(rentalId).then((r) => {
      if (!vivo) return;
      if (!r.ok) setErro(r.error ?? "Não consegui carregar o histórico.");
      setItens(r.itens);
    });
    return () => {
      vivo = false;
    };
  }, [rentalId]);

  const ordem = Object.keys(CAMPOS_HISTORICO);

  return (
    <details className="border border-line p-3 text-sm">
      <summary className="cursor-pointer font-medium text-ink">
        Histórico de alterações{itens && itens.length ? ` (${itens.length})` : ""}
      </summary>
      <div className="mt-2 space-y-2">
        {itens === null && !erro ? <p className="text-muted">Carregando…</p> : null}
        {erro ? <p className="text-accent">{erro}</p> : null}
        {itens && itens.length === 0 && !erro ? (
          <p className="text-muted">
            Nenhuma alteração registrada. O histórico começou a ser gravado com a
            migração 0038; o que mudou antes dela não ficou registrado.
          </p>
        ) : null}
        {(itens ?? []).map((h) => {
          const quem = h.alterado_por_email ?? "sistema (fora do app)";
          const campos = [...h.campos]
            .filter((c) => c in CAMPOS_HISTORICO)
            .sort((a, b) => ordem.indexOf(a) - ordem.indexOf(b));
          return (
            <div key={h.id}>
              <p className="text-xs text-muted">
                {quandoHistorico(h.alterado_em)} · {quem}
              </p>
              {h.acao === "criada" ? (
                <p className="text-ink">
                  Criada:{" "}
                  {valorHistorico("price", h.depois?.price, equipment)},{" "}
                  {valorHistorico("start_time", h.depois?.start_time, equipment)}–
                  {valorHistorico("end_time", h.depois?.end_time, equipment)} em{" "}
                  {valorHistorico("date", h.depois?.date, equipment)}
                </p>
              ) : h.acao === "excluida" ? (
                <p className="text-ink">Excluída</p>
              ) : (
                <ul className="text-ink">
                  {campos.map((c) => (
                    <li key={c}>
                      {CAMPOS_HISTORICO[c]}:{" "}
                      <span className="text-muted line-through">
                        {valorHistorico(c, h.antes?.[c], equipment)}
                      </span>{" "}
                      → {valorHistorico(c, h.depois?.[c], equipment)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>
    </details>
  );
}

/** Os 3 fretes mais recentes de um cliente ou cidade, com botão para reaproveitar. */
/**
 * Tabela de preços por bloco de horas, a mesma que a IA manda aos leads,
 * com o bloco que cobre o horário do aluguel em destaque.
 */
function TabelaDePrecos({
  duracaoMin,
  valorAtual,
  onUsar,
}: {
  duracaoMin: number;
  valorAtual: number | null;
  onUsar: (valor: string) => void;
}) {
  const sugerido = blocoParaDuracao(duracaoMin);
  const h = Math.floor(duracaoMin / 60);
  const m = duracaoMin % 60;
  const duracao =
    duracaoMin > 0 ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : null;
  return (
    <div className="border border-dashed border-line bg-line/25 px-3 py-2.5 text-sm space-y-1.5">
      <p className="font-medium">
        💰 Tabela de preços
        {duracao ? (
          <span className="font-normal text-muted">
            {" "}
            · este aluguel tem {duracao}
            {sugerido ? "" : ", acima do maior bloco"}
          </span>
        ) : null}
      </p>
      <ul className="space-y-0.5">
        {BLOCOS_CO2.map((b) => {
          const destaque = sugerido?.horas === b.horas;
          const emUso = valorAtual === b.valor;
          return (
            <li
              key={b.horas}
              className={`flex items-center justify-between gap-2 ${
                destaque ? "font-medium text-ink" : "text-muted"
              }`}
            >
              <span>
                {destaque ? "▸ " : ""}Até {b.horas} horas · {fmtBRL(b.valor)}
                {b.obs ? <span className="text-xs"> {b.obs}</span> : null}
              </span>
              {emUso ? (
                <span className="text-xs text-muted whitespace-nowrap">em uso</span>
              ) : (
                <button
                  type="button"
                  onClick={() => onUsar(b.valor.toFixed(2).replace(".", ","))}
                  className="text-accent underline whitespace-nowrap"
                >
                  Usar
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ListaFretes({
  titulo,
  itens,
  mostrarCliente,
  onUsar,
}: {
  titulo: string;
  itens: FreteAnterior[];
  mostrarCliente: boolean;
  onUsar: (valor: string) => void;
}) {
  const ultimo = itens[0];
  const valorForm = ultimo.freight_price.toFixed(2).replace(".", ",");
  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted">
          {titulo}
          {itens.length > 1 ? ` · ${itens.length} aluguéis` : ""}
        </span>
        <button
          type="button"
          onClick={() => onUsar(valorForm)}
          className="text-accent underline whitespace-nowrap"
        >
          Usar {ultimo.freight_price === 0 ? "isento" : fmtBRL(ultimo.freight_price)}
        </button>
      </div>
      <ul className="mt-0.5 text-xs text-muted space-y-0.5">
        {itens.slice(0, 3).map((f) => (
          <li key={f.id}>
            {fmtDataCurta(f.date)} ·{" "}
            {f.freight_price === 0 ? "Isento" : fmtBRL(f.freight_price)}
            {mostrarCliente ? ` · ${f.client}` : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

const inputCls =
  "w-full h-11 px-3 bg-paper border border-line text-ink placeholder:text-muted focus:outline-none focus:border-ink transition-colors";

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="block text-sm font-medium text-ink mb-1.5 tracking-tight">
        {label}
      </span>
      {children}
    </label>
  );
}
