import { VoltarAoRadar } from "../VoltarAoRadar";
import { EnviosClient } from "./EnviosClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Envios pelo WhatsApp — Radar de Leads",
};

export default function EnviosPage() {
  return (
    <div>
      <div className="mb-6">
        <VoltarAoRadar />
        <h1 className="font-display text-3xl text-ink tracking-tight mt-2">
          Envios pelo WhatsApp
        </h1>
        <p className="text-muted text-sm mt-1">
          O servidor envia pela Evolution, sem WhatsApp Web aberto. Aqui ficam a
          liberação, os números de teste, os envios e o registro de cada envio,
          tentativa bloqueada e erro.
        </p>
      </div>
      <EnviosClient />
    </div>
  );
}
