"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import type {
  ColumnMapping,
  ColumnRole,
  ImportReport,
  ParseResult,
} from "@/lib/leads/sheet-types";

const ROLE_OPTIONS: { value: ColumnRole; label: string }[] = [
  { value: "phone", label: "Telefone" },
  { value: "name", label: "Nome" },
  { value: "company", label: "Clínica / empresa" },
  { value: "specialty", label: "Especialidade" },
  { value: "city", label: "Cidade" },
  { value: "email", label: "E-mail" },
  { value: "instagram", label: "Instagram" },
  { value: "previous_phone", label: "Telefone anterior (troca o número do lead)" },
  { value: "profile_url", label: "Link do perfil" },
  { value: "crm", label: "CRM" },
  { value: "rqe", label: "RQE" },
  { value: "custom", label: "Guardar como extra" },
];

/**
 * Lê a resposta sem estourar quando ela não é JSON.
 *
 * Um erro não tratado no servidor volta como página de erro do Next, não como
 * JSON. Fazer `res.json()` direto nesse caso lança, o `catch` engole tudo e o
 * usuário vê só "Falha ao importar" — sem nenhuma pista do que aconteceu.
 */
async function lerResposta(
  res: Response,
): Promise<Record<string, unknown> | null> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function mensagemDeErro(
  json: Record<string, unknown> | null,
  res: Response,
  padrao: string,
): string {
  if (typeof json?.message === "string") return json.message;
  if (typeof json?.error === "string") return json.error;
  if (res.status >= 500) {
    return `O servidor respondeu ${res.status}. Se acabou de configurar uma variável de ambiente na Vercel, refaça o deploy — ela só vale depois disso.`;
  }
  return padrao;
}

export function ImportClient() {
  const router = useRouter();
  const [parsed, setParsed] = useState<ParseResult | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [report, setReport] = useState<ImportReport | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(false);

  async function enviarArquivo(file: File) {
    setErro(null);
    setReport(null);
    setCarregando(true);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/leads/import?step=parse", {
        method: "POST",
        body: form,
      });
      const json = await lerResposta(res);
      if (!res.ok || !json) {
        setErro(mensagemDeErro(json, res, "Não consegui ler este arquivo."));
        return;
      }
      const result = json as unknown as ParseResult;
      setParsed(result);
      setMapping(
        Object.fromEntries(result.columns.map((c) => [c.header, c.role])),
      );
    } catch {
      setErro("Falha ao enviar o arquivo.");
    } finally {
      setCarregando(false);
    }
  }

  /** A planilha da última importação, para "importar mesmo assim". */
  const [enviado, setEnviado] = useState<{ rows: unknown[]; mapping: unknown } | null>(null);

  async function confirmar(importarDuplicados = false) {
    // Na segunda passada ("importar mesmo assim") a planilha já saiu da tela:
    // reenvia a mesma que foi conferida.
    const fonte = importarDuplicados ? enviado : parsed ? { rows: parsed.rows, mapping } : null;
    if (!fonte) return;
    setErro(null);
    setCarregando(true);
    try {
      const res = await fetch("/api/leads/import?step=commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...fonte, importarDuplicados }),
      });
      const json = await lerResposta(res);
      if (!res.ok || !json) {
        setErro(mensagemDeErro(json, res, "Não consegui importar."));
        return;
      }
      setReport(json as unknown as ImportReport);
      setEnviado(fonte);
      setParsed(null);
      router.refresh();
    } catch {
      setErro("Falha ao importar.");
    } finally {
      setCarregando(false);
    }
  }

  const temTelefone = Object.values(mapping).includes("phone");

  return (
    <div className="space-y-4">
      {erro ? (
        <Alert variant="danger" title="Deu problema">
          {erro}
        </Alert>
      ) : null}

      {report ? (
        <Alert variant="success" title="Importação concluída">
          <p>
            {report.criados} {report.criados === 1 ? "lead novo" : "leads novos"}
            {" · "}
            {report.atualizados}{" "}
            {report.atualizados === 1 ? "atualizado" : "atualizados"}
            {report.telefonesTrocados > 0
              ? ` · ${report.telefonesTrocados} com telefone trocado`
              : ""}
            {report.invalidos.length > 0
              ? ` · ${report.invalidos.length} linha(s) ignorada(s)`
              : ""}
          </p>
          {report.avisos?.length ? (
            <details className="mt-2" open>
              <summary className="cursor-pointer">
                {report.avisos.length} troca(s) de telefone não feita(s)
              </summary>
              <ul className="mt-1 space-y-0.5">
                {report.avisos.slice(0, 50).map((a, i) => (
                  <li key={i}>
                    Linha {a.linha}: {a.motivo}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          {report.duplicados?.length ? (
            <div className="mt-2">
              <p className="font-medium">
                {report.duplicados[0].importado
                  ? `${report.duplicados.length} linha(s) importada(s) mesmo parecendo duplicado`
                  : `${report.duplicados.length} linha(s) não importada(s): parecem um lead que já existe`}
              </p>
              <ul className="mt-1 space-y-0.5">
                {report.duplicados.slice(0, 50).map((d) => (
                  <li key={d.linha}>
                    Linha {d.linha}: {d.nome} ·{" "}
                    {d.motivo === "instagram" ? "mesmo Instagram de" : "mesmo nome e cidade de"}{" "}
                    <a href={`/derma-lux/leads/${d.existente.id}`} className="underline">
                      {d.existente.nome}
                    </a>
                  </li>
                ))}
              </ul>
              {!report.duplicados[0].importado ? (
                <Button
                  variant="secondary"
                  size="sm"
                  className="mt-2"
                  disabled={carregando}
                  onClick={() => confirmar(true)}
                >
                  Importar estas linhas mesmo assim
                </Button>
              ) : null}
            </div>
          ) : null}
          {report.invalidos.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer">
                Ver linhas ignoradas
              </summary>
              <ul className="mt-1 space-y-0.5">
                {report.invalidos.slice(0, 50).map((inv, i) => (
                  <li key={i}>
                    Linha {inv.linha}: {inv.motivo}
                    {inv.telefone ? ` (“${inv.telefone}”)` : ""}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </Alert>
      ) : null}

      {!parsed ? (
        <Card variant="bordered">
          <label className="block">
            <span className="block text-sm font-medium text-ink mb-2">
              Escolha a planilha
            </span>
            <input
              type="file"
              accept=".csv,.xlsx,.xls,text/csv"
              disabled={carregando}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void enviarArquivo(f);
              }}
              className="block w-full text-sm text-ink file:mr-3 file:px-4 file:py-2 file:border file:border-ink file:bg-paper file:text-ink file:text-sm file:font-medium hover:file:bg-ink hover:file:text-paper file:transition-colors"
            />
          </label>
          {carregando ? (
            <p className="text-sm text-muted mt-3">Lendo a planilha…</p>
          ) : null}
        </Card>
      ) : (
        <Card variant="bordered">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
            <h2 className="font-display text-xl text-ink tracking-tight">
              Confira as colunas
            </h2>
            <span className="text-sm text-muted">
              {parsed.totalRows} linhas encontradas
            </span>
          </div>

          <p className="text-sm text-muted mb-4">
            Detectei o papel de cada coluna automaticamente. Corrija o que
            estiver errado antes de importar.
          </p>

          <div className="space-y-2">
            {parsed.columns.map((col) => (
              <div
                key={col.header}
                className="flex flex-wrap items-center gap-3 py-2 border-b border-line last:border-0"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-ink text-sm truncate">
                    {col.header}
                  </p>
                  <p className="text-xs text-muted truncate">
                    {col.sample.length > 0
                      ? col.sample.slice(0, 3).join(" · ")
                      : "sem exemplos"}
                  </p>
                </div>

                <select
                  value={mapping[col.header] ?? "custom"}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      [col.header]: e.target.value as ColumnRole,
                    }))
                  }
                  className="px-3 py-2 text-base sm:text-sm bg-paper border border-line focus:border-ink focus:outline-none"
                >
                  {ROLE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {!temTelefone ? (
            <Alert variant="warning" className="mt-4">
              Nenhuma coluna está marcada como telefone. O telefone é o que
              identifica o lead — marque uma para continuar.
            </Alert>
          ) : null}

          <div className="flex items-center gap-2 mt-5">
            <Button
              onClick={() => confirmar()}
              loading={carregando}
              disabled={!temTelefone}
            >
              Importar {parsed.totalRows} linhas
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setParsed(null);
                setErro(null);
              }}
              disabled={carregando}
            >
              Cancelar
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
