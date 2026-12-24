# Radar de Leads — WhatsApp + IA

Painel que lê as conversas do WhatsApp da empresa, agrupa por lead (médico ou
clínica), cruza com o histórico de locações da agenda e **recomenda que tipo de
mensagem mandar para cada um, com um rascunho pronto** para revisar e copiar.

Roda em `/derma-lux/leads`, atrás do mesmo login do resto do app.

**Escopo desta versão: recomendar.** O envio sai pelo seu WhatsApp, via link
`wa.me` — o sistema não dispara mensagem sozinho. Isso é deliberado; veja
"Risco de banimento" abaixo.

## Estrutura

```
src/app/derma-lux/
  leads-types.ts      Tipos (Lead, WaMessage, LeadAnalysis)
  leads-shared.ts     Prioridade, formatação de telefone, rótulos
  leads-data.ts       Leitura (Server Components)
  leads-actions.ts    Server Actions (reanalisar, editar, arquivar)
  (app)/leads/        Caixa de entrada, detalhe do lead, importação

src/lib/leads/        Telefone, planilha, detecção de colunas, taxonomia
src/lib/whatsapp/     Adaptador de provedor + ingestão + fixtures
src/lib/ai/           Prompt, schemas, custo e pipeline de análise

src/app/api/whatsapp/webhook    Mensagens novas
src/app/api/whatsapp/backfill   Histórico (NDJSON, retomável)
src/app/api/leads/import        Planilha (multipart)
src/app/api/leads/analyze       Análise em lote

supabase/migrations/0010_whatsapp_leads.sql
```

## Como colocar para funcionar

### 1. Banco

Rode `supabase/migrations/0010_whatsapp_leads.sql` no SQL Editor do Supabase.

**Passo obrigatório em seguida** — libere o seu acesso:

```sql
insert into public.lux_staff (user_id, email)
select id, email from auth.users where email = 'seu-email@exemplo.com'
on conflict (user_id) do nothing;
```

Sem isso o painel abre vazio. E é de propósito: veja "Por que o RLS é
diferente aqui".

### 2. Começar sem o WhatsApp

Dá para usar o painel imediatamente, só com a sua planilha de clientes:
`/derma-lux/leads/importar`. Ela detecta sozinha as colunas de telefone, nome,
clínica, especialidade, cidade e Instagram, e mostra o que entendeu antes de
gravar.

Qualquer outra coluna é guardada inteira em `extra` e aparece na ficha do lead
— nada da planilha é descartado.

Em desenvolvimento, `WHATSAPP_PROVIDER=mock` usa as conversas de exemplo em
`src/lib/whatsapp/fixtures/` — nenhum número real é tocado.

### 3. Conectar o WhatsApp (Evolution API)

A Evolution precisa de um servidor sempre ligado; a Vercel é serverless e não
sustenta o socket do WhatsApp.

**Configurando pelo celular?** Só este passo exige um servidor, e é o único da
lista que normalmente pediria terminal e SSH — coisa ruim de fazer no telefone.
Duas saídas, ambas pelo navegador:

- **Plataforma com deploy por imagem Docker** (Railway, Render e similares):
  você aponta para a imagem da Evolution API, define as variáveis na interface
  e ela sobe. Sem SSH em momento nenhum.
- **Provedor hospedado** (Z-API, UazAPI): não tem servidor nenhum para
  administrar — cria a instância, lê o QR e pronto. Custa mais por mês e exige
  um adaptador novo em `src/lib/whatsapp/`, que é barato de escrever porque a
  interface já está pronta.

Ler o QR Code é naturalmente uma tarefa de celular, então essa parte não muda.

1. Suba a Evolution API (VPS, plataforma Docker ou provedor hospedado).
2. Crie a instância e leia o QR Code **com um chip dedicado ao comercial**,
   não com o celular pessoal.
3. Preencha no `.env`: `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`,
   `EVOLUTION_INSTANCE`, `WHATSAPP_WEBHOOK_SECRET` e `WHATSAPP_PROVIDER=evolution`.
4. Configure o webhook da instância apontando para
   `https://<seu-dominio>/api/whatsapp/webhook?s=<WHATSAPP_WEBHOOK_SECRET>`,
   marcando os eventos de mensagem **enviada e recebida** (o "enviada" é o que
   captura as respostas que a equipe manda pelo celular).
5. No painel, clique em **Sincronizar histórico** para trazer as conversas
   antigas. É retomável: se der timeout, clique de novo que continua de onde
   parou.

### 4. Ligar a IA

Preencha `ANTHROPIC_API_KEY`. Sem ela o painel funciona normalmente, só não
gera sugestões.

## Como a análise funciona

Dois níveis, para não gastar à toa:

| | Modelo | Quando roda |
|---|---|---|
| **Triagem** | Haiku 5.5, esforço `low` | Em todos os leads pendentes |
| **Redação** | Sonnet 5.5 (escolhível), esforço `low` | Só em lead quente ou morno, ou no botão "Gerar mensagem" |

Os modelos atuais pensam antes de responder, e esse pensamento conta no
`max_tokens`: por isso a triagem tem 4000 e a busca de Instagram 8000. Trocar
de modelo não reanalisa nada sozinho (o modelo não entra no hash). Os IDs
antigos (Haiku 4.5, Sonnet 5, Opus 5) ficam em `cost.ts` porque há análises
gravadas com eles.

**Custo gravado.** `input_tokens` é a entrada inteira (sem cache + lida do
cache + gravada no cache). Até a troca para os modelos 5.5, só a parte sem
cache era somada, e o custo das análises com cache saía menor que o real.
O Haiku 5.5 tem duas tabelas de preço: acima de 100 mil tokens de prompt numa
chamada, tudo custa 5× mais (`longo` em `cost.ts`).

A triagem classifica estágio, temperatura, intenção, objeções e equipamento de
interesse. A redação escolhe a ação e escreve a mensagem.

**Quem escreve dá para escolher por clique.** Na ficha do lead, um seletor
oferece Haiku 5.5, Sonnet 5.6 e Opus 5.6 (`src/lib/ai/models.ts`), cada um com a
estimativa em dólares de uma reanálise — calculada sobre o que as últimas 200
análises de fato gastaram, não sobre preço de tabela.

A escolha **vale só para aquele clique** e não é gravada em lugar nenhum: o
botão de analisar em lote continua no padrão, então não existe jeito de a
fatura crescer por uma opção esquecida ligada. A triagem nunca muda — ela roda
em todo mundo e custa quase nada.

O valor vem do navegador, então é validado contra a lista antes de virar o
`model` de uma chamada paga. Modelo fora de `cost.ts` é recusado: sem preço, a
análise gravaria custo zero, e número errado num relatório de fatura é pior que
número ausente.

**Instruções para a IA.** Na tela do lead, acima da escolha de modelo, há um
campo livre gravado em `wa_leads.notes`. Ele entra no contexto como
`<instrucoes_do_dono>`, com peso acima da inferência do modelo (mas nunca acima
da privacidade, da tabela de preços ou de um "não quero receber mensagens").
É salvo por "Salvar sem analisar" (sem custo; marca o lead como pendente) ou
junto com o Reanalisar, e vale para toda análise daquele lead, inclusive a do
lote. Nenhum outro caminho escreve em `notes`: a sincronização e a importação
fazem upsert sem essa coluna, então ela sobrevive a ambas. Vai na mensagem do usuário, e não no system, então editar
não quebra o cache de prompt nem exige subir `PROMPT_VERSION`; entra no hash só
quando existe, então só o lead editado fica desatualizado.

Para mudar o comportamento de **todos** os leads (ser mais assertivo em geral,
por exemplo), o lugar é `src/lib/ai/prompt.ts` — e aí é preciso subir
`PROMPT_VERSION`, o que reanalisa a base inteira.

**Primeiro contato: o aluguel, e por que é fácil.** O rascunho do primeiro
contato abre pelo produto (aluguel do SmartXide Punto por dia, levado e
instalado no consultório) e usa os parâmetros prontos por paciente como o
diferencial de facilidade, não como a oferta. Os parâmetros grátis de um caso
entram no 2º toque, como prova; o 3º traz uma data, o 4º se despede. Só o CO2
fala em parâmetros. Desde a PROMPT_VERSION 8, o primeiro contato traz também
dois ou três exemplos de uso conforme a especialidade: blefaroplastia e
rejuvenescimento da região dos olhos para oftalmologista; rejuvenescimento,
manchas e cicatrizes para dermatologista e cirurgião plástico. Regras e
modelos de mensagem em `src/lib/ai/prompt.ts`.

**Cache por hash.** Antes de chamar a API, o sistema calcula um hash da
conversa + dados do lead + versão do prompt. Se já existe análise com aquele
hash, ela é reaproveitada e não se paga nada. Mudar `PROMPT_VERSION` em
`src/lib/ai/prompt.ts` invalida tudo de propósito.

**Cache de prompt.** O bloco estável (perfil da empresa, catálogo de
equipamentos, taxonomia, regras de tom) leva `cache_control` e vem antes do
contexto volátil. Numa rodada em lote, só a primeira análise paga por ele.

**Custo.** Cerca de US$ 0,002 por triagem e US$ 0,013 por rascunho. Para 300
leads por mês, metade recebendo rascunho, dá algo como **US$ 2 (~R$ 12)**. Toda
análise grava modelo, tokens e custo em `wa_lead_analyses`, e o total aparece no
topo da caixa de entrada — você não vai ser surpreendido pela fatura.

**A prioridade da lista não é da IA.** É uma fórmula em
`src/app/derma-lux/leads-shared.ts`, determinística e conferível: temperatura,
estágio, se o lead falou por último sem ser respondido, e há quanto tempo.

**A ordem da caixa de entrada depende do filtro.** Sem nenhum chip ligado
("Todos" e "Todas"), as conversas mais novas vêm primeiro. Com qualquer chip,
as mais antigas primeiro — pela data da última mensagem, a mesma do card. "Devo
responder" é a exceção: é uma fila, ordenada por há quanto tempo ele espera
resposta. Lead sem mensagem vai para o fim; empates seguem a prioridade acima.

## Por que o RLS é diferente aqui

As tabelas do derma-lux (`rentals`, `equipment`, `blocks`) usam
`to authenticated using (true)` — qualquer usuário logado lê tudo.

**As tabelas de leads não fazem isso.** Estas conversas contêm dado sensível de
saúde (LGPD, art. 11), e o critério aqui é mais estrito por dois motivos:

1. Este projeto do Supabase carrega **contas antigas do EnglishBook**, o app que
   existia neste repositório antes. Elas continuam conseguindo autenticar. O
   cadastro público foi removido junto com aquele app, mas quem já tinha conta
   continua tendo.
2. Mesmo entre logins legítimos da empresa, faz sentido que acesso à carteira de
   clientes seja uma decisão explícita, não um efeito colateral de ter login.

Por isso o acesso é por allowlist (`lux_staff`), e cada pessoa entra nela à mão.
Vale considerar estender o mesmo a `rentals`, `equipment` e `blocks` depois.

## Deduplicação por telefone

O WhatsApp devolve números brasileiros antigos **sem o 9º dígito**
(`553588887777`), enquanto a planilha quase sempre traz ele
(`5535988887777`). Se a chave fosse o telefone como veio, o mesmo médico
viraria dois leads com a conversa dividida ao meio.

`waPhoneKey()` em `src/lib/leads/phone.ts` normaliza isso, e o `unique` do
banco é nessa chave.

## Trocar o telefone do lead

O lead é identificado pelo telefone (`phone_key`). Quando a prospecção acha o
celular de quem estava com o fixo, o **mesmo lead** muda de número — conversa,
análises, locações e marcações seguem com ele. Migração `0031`.

- **Na ficha:** "Trocar telefone", abaixo do número. O número velho aparece em
  "Antes:".
- **Na importação:** coluna **"Telefone anterior"** (também "telefone antigo",
  "número anterior"). A linha com Telefone = celular novo e Telefone anterior
  = fixo troca o número do lead do fixo antes do merge, e o relatório conta
  "com telefone trocado". Sem lead no número anterior, a linha segue como
  sempre. Acabou a aba "Arquivar no Radar".
- **Recusa:** número novo que já é de outro lead (atual ou antigo) não é
  trocado. A ficha mostra o link desse lead; a importação lista em "trocas não
  feitas". Juntar dois leads é decisão do dono.
- **O que é zerado:** `wa_jid` e a verificação do WhatsApp, que eram do número
  velho. A ficha verifica o novo ao abrir.
- **Sincronização:** mensagem de um número em `telefones_anteriores` cai no
  lead atual (`juntarNumerosAnteriores()` em `ingest.ts`), sem recriar o
  antigo e sem trocar o número de volta.
- **Locações:** o gatilho da 0030 também roda na troca, e liga as locações
  soltas do número novo.
- **Exportação:** "Telefone anterior" traz o último número antigo, com o nome
  que a importação reconhece — reimportar não desfaz nada.

Lógica em `src/lib/leads/troca-telefone.ts` (`trocarTelefone()`), usada pela
Server Action `trocarTelefoneLead` e pela rota de importação.

### Perfil, CRM e RQE

Também na `0031`: `perfil_url`, `crm` e `rqe`, preenchidos pelas colunas
"Perfil" / "Link do perfil", "CRM" e "RQE" da planilha. A ficha mostra a
origem pelo domínio do link (Catálogo Médico, Doctoralia ou o site). Link que
não é http(s) com domínio vai para `extra`, nunca para um `href`. O valor da
planilha vence; vazio preserva o que já estava. A importação só escreve essas
colunas quando a planilha traz alguma delas, para planilha comum não depender
da migração.

## Instagram

A planilha de prospecção traz o Instagram escrito de todo jeito: `@fulana`,
`fulana`, `instagram.com/fulana`, o link inteiro com o `?igshid=` que o app
cola junto. `toInstagramHandle()` em `src/lib/leads/instagram.ts` reduz tudo ao
handle, e só o handle é guardado (`wa_leads.instagram`, migração 0015) — o link
do direct é montado na hora.

O que não dá para afirmar que é um perfil (`não tem`, `-`, o link de um post,
um endereço de site) vira `null` e **volta para `extra`**, em vez de sumir: a
ficha continua mostrando o valor como a planilha escreveu.

O botão "Abrir no Instagram" usa `ig.me/m/<handle>`, o equivalente do `wa.me`.
A diferença é que ele **não aceita o texto da mensagem na URL** — por isso o
clique copia a mensagem para a área de transferência no mesmo gesto: o texto
da caixa (o rascunho da IA, com as edições) quando há um, e a apresentação
fixa de `src/lib/leads/apresentacao.ts` quando a caixa está vazia.

Leads importados antes da 0015 não precisam de reimportação: quando a coluna
está vazia, a tela procura o Instagram entre as colunas extras.

### Buscar o Instagram com IA

Lead sem Instagram mostra, na ficha, **"Buscar Instagram com IA"**
(`/api/leads/[id]/buscar-instagram` → `src/lib/ai/buscar-instagram.ts`). O
modelo da triagem pesquisa (ferramenta de pesquisa da própria API, até 4
pesquisas, **restrita ao instagram.com**) com nome, clínica, especialidade,
cidade e telefone, e devolve até 3 candidatos com confiança e motivo. Na web
aberta o perfil sumia atrás de site de clínica e Doctoralia. Ao lado há um
campo para colar o @ ou o link quando o dono já sabe qual é.

**Segunda etapa: o site.** Quando a primeira etapa não acha nada, uma segunda
conversa pesquisa a web aberta (até 2 pesquisas) atrás do site oficial do
médico ou da clínica e abre a página (ferramenta de abrir páginas da API, até 2
páginas, 6 mil tokens cada) para ler o link do Instagram. Motivo: em 23/10/2026,
8 leads que a primeira etapa não achou, nos dois Haiku, tinham o perfil apontado
no próprio site. A trava vale igual: o @ precisa aparecer no texto da página
aberta ou num resultado. Custa uns US$ 0,02 a mais, só nos leads sem resultado.
Se a segunda etapa falhar (erro da API, site fora do ar), a busca devolve o
resultado da primeira, e o erro vai só para o log.

O prompt ensina os padrões de @ deste público, tirados de mais de 200 perfis da
planilha de prospecção: dr/dra + primeiro nome + um sobrenome, sufixo
`.dermato`/`oftalmo`/`plastica`, apelidos, clínica com o @ do médico. E manda
pesquisar o @ provável como palavra quando o nome não basta. Os padrões só
guiam a pesquisa: o @ continua tendo de aparecer nos resultados.

O índice da pesquisa pode estar velho: um @ renomeado ou apagado continua
aparecendo, e passa pela trava acima. O prompt manda preferir o @ cujo próprio
perfil apareceu como resultado e rebaixar para confiança baixa o que só aparece
citado ou tem cara de conta antiga. Atenção ao conferir: o Instagram no
navegador, sem login, às vezes mostra "Something went wrong" para perfil que
existe; perfil que não existe mostra "Esta página não está disponível".
**Pistas montadas no código.** O modelo da triagem pesquisava o nome completo
da planilha ("Izabela Lidia Soares Cardeal"), que nunca é o nome do perfil
("Izabela Cardeal", `@izabelacardealdermato`). Agora `pistas()` tira do nome as
pessoas (inclusive "Clínica Dra. X" e os médicos entre parênteses), corta a
descrição, e manda o nome curto, até 15 @ prováveis e o CRM achado no nome ou
nas colunas extras — médico costuma pôr o CRM na bio. Contra os 229 pares
nome → @ da planilha de prospecção, o @ real está entre os palpites em 128
(56%). Os palpites só orientam a pesquisa: a trava de "apareceu nos
resultados" continua valendo.

**@ prováveis como link, sem IA.** A ficha mostra os 8 primeiros palpites de
`montarPalpites()` (`src/lib/leads/instagram-palpites.ts`, código puro) como
links, cada um com "usar", e uma pesquisa pronta no Google. Abrem no Instagram
do dono, logado no celular: o perfil que existe aparece, e o que não existe diz
que não existe. Os palpites vêm em níveis (dr/dra + nome, dr.a + nome, nome +
sufixo da especialidade, nome sozinho), e o @ real fica entre os 8 primeiros em
122 dos 229 pares da planilha. Os níveis existem por causa de dois testes
reais: a pesquisa da IA procurou exatamente "izabelacardealdermato" e o índice
não tinha o perfil, e o servidor tentou abrir a página dos @ direto no
Instagram e foi barrado nas 8 tentativas (pede login para IP de datacenter).
Por isso essa conferência pelo servidor foi retirada. A tela da busca também
lista o que a IA pesquisou.

Cada candidato tem **"Não existe / não é ele"**: o @ sai da lista e vai no
`excluir` das próximas buscas daquele lead (prompt e filtro), porque o índice
devolve o mesmo perfil apagado toda vez. A lista fica no `localStorage` do
navegador, por lead, até 20 perfis, com "limpar" na ficha.
Conferir a existência pelo servidor não é confiável: o Instagram pede
login para IP de datacenter. Nome com médicos entre parênteses ("Clínica X
(Dr. A e Dra. B)") vira uma pesquisa por pessoa, e não é descartado.

- **Nada é salvo sozinho.** O dono abre o perfil e toca em "Usar este", que
  chama `definirInstagram` e marca a análise como desatualizada.
- **@ inventado é barrado no código:** só passa candidato cujo @ aparece na URL
  ou no título de algum resultado da pesquisa.
- **Custo:** tokens do modelo + US$ 0,01 por pesquisa, mostrado na tela a cada
  busca. Só gasta quando o dono clica.
- Coluna extra da planilha só vai para a pesquisa se for curta (até 80
  caracteres): observação longa pode falar de paciente.
- Se a pesquisa na web estiver desligada na organização da Anthropic, a tela
  diz para ativar no console.
- **@ errado:** ao lado do @ na ficha, "perfil errado?" abre a mesma busca. O
  @ atual vai como `excluir`: o prompt diz que ele está errado e o código o
  descarta mesmo se voltar.
- **Remover @:** quando não há @ certo para pôr no lugar, "remover @" tira o
  perfil e deixa só o WhatsApp (`removerInstagram`). Marca
  `instagram_escolhido_em` e "Instagram não encontrado", para a planilha não
  devolver o mesmo @. É o espelho de "Número errado", que tira o WhatsApp e
  mantém o Instagram.
- **O @ escolhido na ficha vale mais que a planilha.** `definirInstagram`
  marca `instagram_escolhido_em` (migração 0019), e a importação não troca um
  @ marcado, mesmo que a planilha traga outro. Sem a migração, as duas pontas
  seguem funcionando com a regra antiga (a planilha manda).

**Modelo:** a ficha e o lote usam o Haiku 5.5 (`INSTAGRAM_LOTE_MODEL`,
separado da triagem para poder trocar sozinho); `lote: true` só muda a origem
gravada no gasto. Até 23/12/2026 a ficha usava o Sonnet. No teste da issue 185
(10 leads com @ já escolhido, mesmos dados), o Haiku acertou 5 e o Sonnet 6,
com o Haiku a US$ 0,055 por busca contra US$ 0,18, e o dono escolheu só o
Haiku. Em 23/10/2026 o Haiku
4.5 e o 5.5 buscaram os mesmos 14 leads: nenhum dos dois achou perfil, e o 5.5
saiu ~25% mais barato (US$ 0,043 contra 0,058 por lead). A maior parte do
custo são as pesquisas na web (US$ 0,01 cada), iguais em qualquer modelo. O
modelo aparece ao lado do custo na ficha.

**Gasto gravado.** Cada busca (ficha ou lote, com ou sem candidato) grava uma
linha em `wa_instagram_buscas` (migração 0027): modelo, pesquisas, tokens e
custo. O cabeçalho do Radar soma esse gasto ao lado do das análises. É o
maior item da fatura: até 4 pesquisas a US$ 0,01 cada, mais os resultados
lidos como tokens. Sem a migração, a busca funciona e o gasto só vai para o log.

### Buscar Instagram em lote

Nos chips **"Nunca abordado"** e **"Nunca abordado sem WhatsApp"**, um painel
acima da lista roda a mesma busca da ficha em até 10 leads por clique, de cima
para baixo, uma por vez (`BuscaInstagramLote.tsx`, rota
`/api/leads/[id]/buscar-instagram`). Duas simultâneas falharam as dez no
primeiro teste: cada busca lê dezenas de milhares de tokens de resultado e
estoura o limite por minuto da conta. Limite (a rota devolve 429) ou tempo
esgotado (504) esperam 1 minuto e repetem o lead uma vez; o motivo da falha
aparece na tela, e três falhas seguidas param o lote.

- Pula quem já tem Instagram e quem já foi buscado.
- **Nada é salvo sozinho.** Cada achado vai para "Para conferir" com o link do
  perfil, "Usar" (`definirInstagram`) e "Não é ele". A IA já deu confiança
  alta a perfil que não existia.
- Os achados ficam no navegador (`localStorage`, `radar:ig-lote`): fechar a
  tela não joga fora busca paga. Os buscados sem resultado também ficam lá,
  para o lote seguinte não repetir. "incluir de novo" os devolve à fila.
- "Não é ele" usa a mesma lista de rejeitados da ficha
  (`radar:ig-rejeitados:<id>`), e a próxima busca daquele lead a recebe como
  `excluir`.
- O laço roda no navegador: sair da tela interrompe. Chave da IA ausente ou
  pesquisa desligada param o lote no primeiro erro.

### Sincronização do direct (parada: depende da revisão da Meta)

**Estado atual:** o código existe, mas os botões foram tirados do radar. Com o
app em modo desenvolvimento, a Meta aceita o token e responde, mas devolve
**zero conversas** — em todas as variantes da consulta, inclusive com um perfil
testador conversando com a conta. Ler o direct exige o acesso avançado de
`instagram_business_manage_messages`, que passa pela revisão do app, e o dono
decidiu não fazer. Para religar depois da revisão: devolver os botões de
`InboxActions.tsx` (commit "Radar: sincronizar o direct do Instagram…" e o do
diagnóstico com variantes) — a rota e a biblioteca continuam no lugar.

O que o código faz: lê o direct do @luxderma.lasers pela API oficial da Meta
(Instagram API com login do Instagram; app "Lux Derma Radar", portfólio
luxderma.lasers). Código em `src/lib/instagram/` e `/api/instagram/sync`.

- **Onde cai:** em `wa_messages`, com `provider = 'instagram'` e
  `chat_id = 'ig:<id da pessoa>'`. A conversa é colada no lead cujo
  `wa_leads.instagram` é o @ da pessoa. Perfil que não é de nenhum lead **não**
  cria lead (lead nasce de telefone) — a tela lista essas conversas para o dono
  pôr o @ no lead certo. Dois leads com o mesmo @ também ficam de fora.
- **Datas:** resposta dele vai para `last_inbound_at` (e marca
  `needs_analysis`); mensagem nossa vai para `instagram_sent_at`, a mesma
  coluna do botão manual.
- **Limite da Meta:** só as 20 mensagens mais recentes de cada conversa.
- **Incremental:** `ig_conta.ultima_sync_em` (migração 0018) guarda a última
  leitura completa; a próxima para na primeira conversa mais velha que ela.
  "Reler Instagram" ignora a marca.
- **Sem estado no servidor:** cada chamada devolve o cursor `after` e a tela
  encadeia, como no "Analisar pendentes".
- **Token:** `INSTAGRAM_ACCESS_TOKEN` na Vercel, 60 dias. Cada sincronização o
  renova (a partir de 3 dias de idade) e guarda o novo em `ig_conta`, que tem
  RLS sem policy — só o service role lê. Trocar a variável na Vercel invalida o
  guardado (compara um hash). Basta sincronizar pelo menos uma vez a cada 60
  dias.
- **Sem tempo real:** o webhook da Meta exige o app publicado, o que passa por
  revisão. Por isso a leitura é sob demanda.
- "Testar Instagram" mostra a conta conectada e a resposta crua das 3 conversas
  mais recentes, sem gravar nada.

### "Já enviei pelo Instagram" continua existindo

Mensagem que sai pelo WhatsApp **volta** na sincronização: o `last_outbound_at`
do lead se atualiza sozinho e o painel sabe. Pelo direct, até a migração 0018,
não volta nada enquanto a sincronização estiver parada (ver acima).

Por isso `wa_leads.instagram_sent_at` (migração 0016) nasceu como um botão
na ficha, e não como um evento. O botão fica: marca na hora, sem sincronizar. É data e não booleano porque "mandei há três
meses e não respondeu" é outra situação que "mandei ontem".

O clique em "Abrir no Instagram" **não** marca sozinho: abrir não é enviar, e um
lead marcado por engano some da fila sem nunca ter recebido nada.

A marca entra no contexto da IA junto com o handle — sem ela o modelo lê um lead
já abordado como alguém com quem nunca se falou, e volta a sugerir primeiro
contato.

### De quem é a bola

`estadoContato(lead)` (em `leads-shared.ts`) reduz o lead a um de três estados
**excludentes** — todo lead está em exatamente um, e a soma dos três chips fecha
com o total da carteira:

| Estado | Quando | O que aparece no card |
|---|---|---|
| `devo_responder` | ele falou por último | selo `responder ele` |
| `aguardando_ele` | a última saída foi nossa (WhatsApp ou Instagram) | `✓ mandei no <canal> há N dias` |
| `aguardando_ele` (sem canal) | nenhuma saída registrada, mas o dono marcou a situação como em conversa, cliente ou inativo | nada |
| `nunca_abordado` | nenhuma saída registrada e nenhuma dessas marcações | nada — a ausência é o sinal |

**"Nunca abordado sem WhatsApp"** é a fila do Instagram: os leads de "Nunca
abordado" (descartado fora) cujo WhatsApp foi **confirmado** como inexistente
(`temWhatsApp() === false`, verificação da `0020`). Fixo ainda não verificado
não entra, porque muita clínica tem WhatsApp Business no fixo: rode antes o
botão de verificação em lote da caixa. É um subconjunto de "Nunca abordado" e
não entra na soma dos três chips de contato.

**"Nunca abordado com WhatsApp"** é o espelho: a fila do primeiro contato pelo
WhatsApp, com os leads de "Nunca abordado" (descartado fora) cuja conta foi
**confirmada** (`temWhatsApp() === true`). Não verificado fica fora dos dois
chips até o botão de verificação em lote passar por ele.

**"Sem WhatsApp"** é o recorte para análise: todo lead com WhatsApp confirmado
como inexistente, fixo ou celular, em qualquer estado e com descartado
incluído. Combina com a linha de situação (ex.: "Sem WhatsApp" + "Descartado").

Na caixa de entrada, dois chips deixam de fora quem o dono já pôs de lado, sem
mudar o estado: **frio confirmado** sai de "Devo responder" e **descartado** sai
de "Nunca abordado". Por isso a soma dos três chips pode ficar abaixo do total.
A ficha do lead continua mostrando o estado real.

**"Resposta automática"** é o recorte de "Devo responder" (frio confirmado
fora) em que a última mensagem dele parece robô da clínica: saudação e ausência
do WhatsApp Business (que começam com um U+200E invisível), "seja bem-vindo",
horário de atendimento, menu "1 - … 2 - …", encerramento por falta de
interação. Regra de texto, sem IA, em `src/lib/leads/resposta-automatica.ts`,
calculada no servidor com o texto inteiro antes de a prévia ser cortada. O
"agradecemos o contato" solto não conta, porque é como se recusa à mão. É para
conferir, não uma certeza; o card troca "responder ele" por "resposta
automática", e "Devo responder" continua igual.

**"Nunca respondeu"**: saiu mensagem nossa (WhatsApp ou Instagram) e nunca
chegou nada dele (`last_inbound_at` nulo), sem situação marcada pelo dono e sem
locação. Resposta pelo direct não sincroniza: quem respondeu só lá fica aqui
até ser marcado "Em conversa".

**Marcar à mão.** A ficha do lead tem o bloco "Resposta do lead" com
"Resposta automática", "Resposta humana" e "Nunca respondeu". A marcação
(`wa_leads.resposta_manual`, migração `0029`) vale por cima da regra nos dois
chips: "Resposta humana" tira o lead dos dois. Tocar de novo, ou em "Voltar a
seguir a regra automática", limpa a marcação. A lógica dos dois chips mora em
`respostaEfetiva()` (`leads-shared.ts`), a mesma na lista e na ficha. A IA não
lê esta marca.

**Resposta humana pela regra** (#192): ele falou por último sem cara de robô,
ou ele respondeu de gente e nós já respondemos de volta. O segundo caso só
vale onde o texto da última mensagem dele está à mão: a ficha (conversa
inteira) e a Fila do dia (busca a última dele para quem respondeu nos últimos
30 dias). Na fila, esse segundo caso só conta se a resposta veio depois da
montagem do dia, e o aviso "respondeu depois do envio, leia a conversa"
aparece também em item já feito.

**Terceira linha: canais**, calculada (o dono não marca nada) e combinável com
as outras duas por interseção. São dois grupos independentes, e clicar de novo
no chip ligado o desliga:

- **Com / Sem Instagram**: tem `instagramDoLead()`, a mesma fonte do botão da ficha.
- **Instagram não encontrado**: o dono marcou que não achou o perfil
  (`instagram_nao_encontrado_em`, migração `0026`). **A busca com IA marca
  sozinha** quando volta vazia para um lead sem @ (na ficha e no lote); o dono
  também marca na ficha ou em "Nenhum é ele" da busca em lote. Sai de "Sem
  Instagram" e da fila da busca em lote, e fica assim até um @ ser salvo
  (`definirInstagram` limpa a marca). "desfazer" na ficha o devolve à fila.
- **Não mandei no Instagram**: recorte de "Com Instagram" sem `instagram_sent_at`
  (o botão "Já enviei pelo Instagram"). Não olha o WhatsApp; para cruzar, combine
  com o grupo do WhatsApp.
- **Já mandei / Não mandei no WhatsApp**: `last_outbound_at`, ou seja, só a
  mensagem nossa trazida pela sincronização (a mesma régua de `estadoContato`).
  Quem o WhatsApp **confirmou** não ter conta (fixo ou celular) fica fora dos dois. Número ainda não
  verificado continua em "Não mandei".

Descartado e cliente ativo ficam fora de todos os chips de canal (cliente
inativo continua: é para reabordar).

A regra do `devo_responder` é a mesma de sempre, agora num lugar só: ela estava
copiada na lista, no `priorityScore` e no prompt da IA, e as três cópias tinham
de concordar para a tela não mentir.

**"Analisar" e "Gerar mensagem assim mesmo" abrem o WhatsApp sozinhos** quando
a IA termina e escreveu mensagem,
com o texto pronto (no celular pelo esquema `whatsapp://`, na mesma aba, porque
o navegador bloqueia aba nova sem toque; no computador tenta o wa.me em aba
nova). Não abre para quem o WhatsApp confirmou não ter conta. Também não conta
como envio.

**Cópia do rascunho e clique em "Abrir no WhatsApp" não contam como envio.**
Abrir o app não é ter enviado, e foi decisão do dono que só o fato conte. O preço
é o atraso: mensagem mandada pelo WhatsApp só entra no painel quando volta do
celular, em "Sincronizar histórico". A ficha avisa isso em quem está como
`nunca_abordado` e tem telefone — sem o aviso, o primeiro lead abordado e ainda
não sincronizado parece defeito. No Instagram vale o botão manual.

"Ele falou por último" compara `last_inbound_at` com a nossa saída mais recente
por **qualquer** canal (`last_outbound_at` ou `instagram_sent_at`). Sem isso,
uma resposta dada no direct deixava o lead em "Devo responder".

O chip da barra ainda se chama `aguardando_resposta` no código — é o `id`
original, usado como chave de `Record` em vários pontos. O rótulo na tela virou
**"Devo responder"** porque "Esperando resposta" dizia o contrário do que o
filtro faz.

### Reativar ex-cliente

Chip **"Reativar ex-cliente"**, na linha de cima: a fila de recompra. Entra
quem já alugou (agenda), está há mais de `DIAS_SEM_ALUGAR_REATIVACAO` (30)
dias sem locação, sem nenhuma futura marcada, e não recebeu
mensagem nossa, por WhatsApp ou Instagram, nos últimos
`DIAS_ESPERA_REATIVACAO` (30) dias. São 30 dias, e não os 3 meses de
`MESES_CLIENTE_ATIVO`, por escolha do dono: a reabordagem começa antes de o
cliente virar "inativo", então a fila inclui clientes ainda ativos. Só o
rótulo "descartado" do dono tira da fila, e frio confirmado também.
"Descartado" só grava com motivo (`updateLeadStatus` recusa sem), e a IA
nunca descarta sozinha: um "no momento não" fica na base. O rótulo
"cliente" não tira: o dono marca assim quem já alugou, que é quem a fila
procura. Regra em `paraReativar()`
(`leads-shared.ts`).

A ordem é por valor: quem mais somou na agenda (R$, depois número de
locações) primeiro; empate, quem está parado há mais tempo. O rascunho é o
de sempre — a IA já escolhe `reativacao_inativo` para quem foi cliente.

Todo card de quem já alugou mostra `alugou N× · última há X` (ou
`tem locação marcada`), da view `wa_lead_rentals`.

## Fila do dia

Bloco no topo do Radar com o trabalho de hoje, na ordem combinada com o dono.
Montado às **6h** (São Paulo), **de segunda a sexta**, por um cron da Vercel e guardado em
`fila_do_dia` (`0032`), para a lista ficar parada o dia inteiro e mostrar o
progresso ("12 de 70 feitos"). Regras puras em `src/app/derma-lux/fila-do-dia.ts`.

| Seção | Quem entra |
|---|---|
| Responder | "Devo responder", o mais recente primeiro |
| Quentes | Quente ou quente confirmado, fora de "Responder" |
| Retomar contato | A última palavra foi nossa e venceu a próxima mensagem. Etapa pelos toques sem resposta (dias com mensagem nossa depois da última resposta dele, em `wa_messages` + "Já enviei pelo Instagram"): 1 toque → 2ª mensagem, 2 → 3ª, 3 → despedida; com 4 ele sai da seção. Vence 4, 10 e 20 dias depois do 1º toque, e nunca menos de 4 dias depois do último |
| Primeiro contato pelo WhatsApp | Nunca abordado com WhatsApp confirmado e sem locação na agenda, os 15 de maior prioridade |
| Primeiro contato pelo Instagram | Nunca abordado sem WhatsApp, com @, sem direct enviado e sem locação na agenda, até 10 |
| Reativar ex-cliente | A regra de `paraReativar()` |

Ficam fora de tudo: descartado, frio confirmado, arquivado e grupo. Cada lead
entra numa seção só. "Feito" é fato, como em "De quem é a bola": mensagem nossa
(WhatsApp sincronizado ou "Já enviei pelo Instagram") depois da montagem, o
lead tirado do jogo, ou — em "Responder" — a bola ter deixado de ser nossa.

**O cron** (`/api/cron/fila-do-dia`, `vercel.json` `0 9 * * 1-5` UTC) também
analisa os leads da fila que estão pendentes, até ~35 s, para os rascunhos
estarem prontos. Mesma regra do botão "Analisar pendentes" (triagem sempre,
redação só para quente/morno), então o custo é o de sempre e fica gravado em
`fila_do_dia.custo_usd`.

**Configuração na Vercel:**
- `CRON_SECRET` (obrigatória): sem ela a rota responde 401 e a fila não é
  montada. A Vercel manda o segredo sozinha no cabeçalho do cron.
- `FILA_AVISO_WHATSAPP` (opcional): um número; o resumo das 6h vai por
  WhatsApp pelo provedor. Uma mensagem por dia para um número seu.

Sábado e domingo não têm fila, por escolha do dono: o bloco só diz isso. A
fila de segunda já pega o que chegou no fim de semana.

Sem a fila de hoje (cron não rodou), o bloco mostra **"Montar agora"**, que só
monta se ainda não existir — remontar no meio do dia zeraria o progresso.

**Uma fila por dia, só com lead real (21/12).** A fila guarda só ids; o nome
na tela vem do lead, ao vivo. Por isso:
- A montagem (cron ou botão) **não sobrescreve** a fila do dia: se já existe,
  mantém; se duas rodarem juntas, a primeira gravada vence (`ignoreDuplicates`).
  Em 21/12 o botão montou às 06h11 e o cron remontou às 06h15, trocando a lista.
- Antes de gravar, todo item precisa resolver para um lead que existe em
  `wa_leads` (`exigirFilaValida`, `src/lib/leads/fila-validacao.ts`). Se algum
  não resolver, nada é gravado e o motivo vai para o log (`[fila-do-dia]`). A
  fila é relida depois de gravada e conferida de novo.
- Na tela, cada item mostra o começo do id do lead (`#9a180b28`, o id inteiro
  ao passar o mouse). Item cujo lead não veio aparece como **"Lead arquivado"**
  ou **"Erro: lead não encontrado na base"**, nunca com outro nome, e o caso
  não encontrado vai para o log do servidor com seção e id.
- Teste: `bun test src/lib/leads/fila-validacao.test.ts` (monta, relê, compara
  ids e nomes e confirma que todos existem; item fantasma faz abortar).

## Janelas da rota

`/derma-lux/leads/janelas` (link "Janelas da rota" no topo do Radar). O laser
vai até o médico, então cada locação marcada põe o equipamento numa cidade, num
dia. O dia vizinho livre, para quem está perto, sai quase de graça: é a janela.

- **Janela** = dia anterior ou seguinte a uma locação dos próximos 30 dias, com
  o mesmo equipamento sem locação. Fechamento de meio período deixa só a outra
  metade; fechamento do dia inteiro elimina a janela. Hoje não conta.
- **Perto** = até **100 km em linha reta** (`RAIO_KM`) entre a cidade da
  locação e a do lead. A estrada costuma ser 20–30% maior.
- **Desconto** = **15% na locação** (`DESCONTO_JANELA`), escolhido pelo dono. A
  mensagem fala em porcentagem e nunca num valor em reais, para não sair preço
  fora da tabela.
- **Ordem** (código puro em `janelas.ts`): já alugou +5, temperatura (quente 3,
  morno 2), interesse no mesmo equipamento +2, "responder ele" +1, e a
  distância só desempata (100 km = −1). Saem descartados, frio confirmado,
  adiados, grupos, o próprio cliente da locação-âncora e quem já tem locação
  naquele dia. Cada janela mostra os 25 primeiros.
- **Mensagem** fixa, sem IA e sem custo, com "Abrir no WhatsApp", "Copiar e
  abrir no Instagram" e "Copiar". "Já ofereci" é um lembrete no navegador
  (`localStorage`), não um fato, pela mesma regra de "De quem é a bola".

**De onde vem a cidade.** Sem API de geocodificação: `src/lib/geo/` tem os
5.570 municípios do IBGE com coordenadas e DDD (`municipios-dados.ts`, gerado
de kelvins/municipios-brasileiros, MIT). Da locação, a cidade é procurada no
endereço livre da agenda (pedaços que começam por "Rua", "Jardim" etc. são
ignorados, e com UF escrita só vale cidade daquela UF); sem achar, vale a
cidade do lead conciliado à locação. Do lead, é a coluna `city`/`uf` da
planilha. Homônimos se resolvem pela UF e depois pelo DDD; se ainda sobrar
dúvida, a cidade fica desconhecida em vez de chutada.

Locação sem cidade reconhecida aparece num aviso no pé da tela: basta terminar o
endereço com "Cidade - UF". Lead sem cidade aparece numa lista à parte da
janela quando o DDD do telefone é o da cidade da locação.

A tabela de municípios só é lida no servidor: a mensagem é montada lá, e a tela
importa apenas os tipos de `janelas.ts`.

### Link do Instagram para o WhatsApp da Lux

Pelo direct, responder custava ao médico copiar um número e trocar de app. A
mensagem da janela para o Instagram termina com um link curto,
`https://<domínio>/j/K7P3QX`, que abre o **WhatsApp da Lux** já com
"Vi no Instagram a janela do SmartXide Punto (quinta, dia 15/10, à tarde,
região de Araçatuba/SP) e tenho interesse. Código: K7P3QX". Ele só toca em
enviar.

- **Configuração:** `LUX_WHATSAPP` (o número comercial, com DDD) na Vercel e a
  migração `0023_janela_ofertas.sql`. Sem o número, a mensagem sai sem link e
  a tela avisa. O domínio do link é o mesmo em que o painel está aberto.
- **Código:** 6 caracteres sem 0/O/1/I/L, derivado de lead + equipamento + dia
  (`codigoDaJanela()`), então a mensagem fica pronta antes do toque e a cópia
  no iPhone não espera o banco. A oferta é gravada em paralelo quando o dono
  toca em "Copiar e abrir no Instagram" (ou "Copiar para o Instagram", para
  lead sem @).
- **Três fatos, nenhum suposto:** a oferta existe (copiada), o médico tocou no
  link (`cliques`, contado pela rota pública com a service role) e a mensagem
  com o código chegou (`respondida_em`, gravado pela ingestão do WhatsApp com o
  lead de onde ela veio). A tela mostra o mais avançado dos três, com o atalho
  para a conversa nova.
- **A rota `/j/` é pública** e fica fora do middleware. Ela não devolve nada
  do lead: quem chutar um código vê só dia e cidade de uma janela. Qualquer
  falha (código desconhecido, tabela ausente, chave de serviço faltando) ainda
  leva ao WhatsApp, com texto genérico.
- **Limite do Instagram:** numa solicitação de mensagem (quem não segue a
  conta), o Instagram pode mostrar o link sem deixar tocar até o médico aceitar
  a conversa.

## Exportar planilha

"Exportar planilha", no topo do Radar, baixa um `.xlsx` com a carteira inteira
(`/api/leads/exportar`, só `lux_staff`): os dados da importação mais tudo o que
o Radar juntou depois — Instagram escolhido, verificação do WhatsApp, situação,
de quem é a vez, temperatura, leitura da IA (estágio, objeções, ação, resumo,
rascunho), datas de contato, locações da agenda e as instruções para a IA.
Entram também os arquivados (coluna "Arquivado"); grupos ficam de fora. As
colunas originais da planilha (`extra`) voltam no fim com o cabeçalho de
origem. Os cabeçalhos principais são os que a importação reconhece e os demais
evitam as palavras dela, então o arquivo pode ser reimportado.

## O número tem WhatsApp?

Telefone fixo às vezes tem WhatsApp (o Business aceita fixo) e às vezes não, e
celular também falha (número antigo, de recepção, desativado) — e
o aplicativo só conta depois do toque, com o aviso "isn't on WhatsApp". O painel
pergunta antes, ao próprio WhatsApp, pela rota `/chat/whatsappNumbers` da
Evolution (o `onWhatsApp` do Baileys, a mesma consulta que o app faz). É a
resposta de verdade, não um palpite pelo formato do número.

- **Fixo** = 55 + DDD + 8 dígitos começando em 2–5 (`ehFixoBR()`). Celular
  antigo sem o 9º dígito também tem 12 dígitos, mas começa em 6–9.
- **A ficha verifica sozinha** ao abrir um lead sem conversa e ainda não
  verificado, fixo ou celular. Sem
  WhatsApp, o botão "Abrir no WhatsApp" some e entra "Ligar". "Verificar de
  novo" refaz a consulta.
- **"Verificar números no WhatsApp"**, na caixa de entrada, faz a carteira toda
  (fixo e celular, descartado fora): lotes de 25, no máximo 100 por clique. Card
  sem WhatsApp ganha o selo "sem WhatsApp" e sai de "Não mandei no WhatsApp".
- **Uma consulta por número.** A resposta fica em `wa_leads.whatsapp_existe` /
  `whatsapp_verificado_em` (migração 0020). Lead com conversa sincronizada nem é
  consultado: a conversa já prova a conta.
- Celular passou a ser verificado porque celular sem WhatsApp enchia o filtro
  "Não mandei no WhatsApp". O volume continua limitado: só quem nunca teve
  conversa, uma vez por número, 100 por clique (ver "Risco de banimento").

## Mensagens novas não aparecem

"Testar conexão" verifica, além da conexão, os três elos por onde uma
mensagem nova passa — e diz qual quebrou:

1. **WhatsApp → Evolution**: a mensagem mais recente guardada na Evolution.
   Com mais de um dia, nenhuma sincronização resolve: reinicie a instância.
2. **Evolution → webhook**: como o webhook está cadastrado (`/webhook/find`)
   e o último aviso gravado em `wa_webhook_events`.
3. **Evolution → Radar**: a mensagem mais recente no Radar e quantos contatos
   recentes chegaram só com LID sem ninguém saber quem são.

Mensagem só com LID de um contato **já identificado antes** agora se resolve
sozinha, no webhook e na sincronização: `lidsAprendidos()` procura o LID em
`wa_leads.wa_jid` e `wa_messages.chat_id`. Antes, o mapa do `remoteJidAlt` só
valia para as páginas lidas naquela rodada, e o webhook nem tinha esse mapa.

"Sincronizar histórico" (incremental) lê até um dia antes da mensagem mais
recente do Radar. O critério antigo — parar na primeira página sem nada novo
gravado — só enxergava as mensagens com telefone e parava cedo demais.

## Privacidade

- **Mídia não é baixada.** Guardamos url e mimetype; o binário nunca entra no
  Storage nem é enviado à IA. Foto de paciente armazenada é um problema de
  compliance que este projeto não precisa ter.
- Na transcrição enviada ao modelo, mídia vira rótulo (`[imagem]`,
  `[áudio]`), e o prompt proíbe explicitamente repetir qualquer identificação
  de paciente.
- Vale limpar `wa_messages.raw` e `wa_webhook_events` com mais de 90 dias — é
  onde o payload bruto se acumula.

## Risco de banimento

A Evolution API não é oficial e contraria os termos da Meta. Onde isso morde:

- **Ler é quase sem risco.** Um número que só recebe e sincroniza tem perfil de
  uso igual ao de um humano.
- **Enviar em volume é o que derruba número.** Por isso `sendText()` existe no
  adaptador mas **não tem botão no painel**: a mensagem sai pelo `wa.me`, ou
  seja, pelo seu WhatsApp de verdade.
- **Verificar número também é consulta.** Muitas consultas de número
  desconhecido parecem raspagem de lista. Por isso a verificação só pega fixos,
  guarda a resposta e vai em lotes pequenos.
- **Use um chip dedicado.** Se o número cair, você perde o número comercial e o
  histórico junto — e o banco passa a ser a sua cópia de segurança dele.

## Testar sem número real

```bash
# entrega normal
curl -X POST "http://localhost:3000/api/whatsapp/webhook?s=$WHATSAPP_WEBHOOK_SECRET" \
  -H "content-type: application/json" \
  --data @src/lib/whatsapp/fixtures/messages-upsert.json

# a mesma chamada de novo -> {"received":true,"duplicate":true}
# segredo errado -> 401
```

No SQL Editor:

```sql
select count(*) from public.wa_leads;
select direction, count(*) from public.wa_messages group by direction;
select version, temperature, recommended_action, model, cost_usd
  from public.wa_lead_analyses order by created_at desc limit 10;
select sum(cost_usd) from public.wa_lead_analyses;
```

O teste de RLS que mais importa: entre com uma conta que **não** esteja em
`lux_staff` — por exemplo uma das contas antigas do EnglishBook — e tente
`supabase.from("wa_messages").select("*")` no navegador. Tem que voltar vazio.

## O que ficou para depois

- ~~Enviar pelo painel~~ — feito na 0043: ver "Envio pelo servidor (0043)".
- Follow-up automático: o campo `snoozed_until` existe, mas o envio continua
  manual. O `vercel.json` voltou com o cron da Fila do dia; sobra um slot do
  Hobby.
- ~~Conciliar automaticamente `rentals.wa_lead_id`~~ — feito na 0014: a
  conciliação virou a função `conciliar_rentals()`, chamada ao fim de cada
  backfill.
- ~~Locação cadastrada depois do último backfill ficava sem lead~~ — feito
  na 0030: um gatilho liga a locação ao lead ao criar ou trocar o telefone, e
  outro liga as locações soltas quando o lead é criado depois.

## Desempenho da caixa de entrada

- **A lista recebe só o que mostra** (`paraALista()` em `leads/page.tsx`): sem os
  textos longos da análise, com a mensagem cortada em 200 caracteres e com só a
  coluna extra do Instagram. Com ~950 leads isso tira cerca de 700 kB do que o
  celular baixa a cada visita. A prioridade é calculada antes, com tudo.
- **"← Voltar ao radar" vira o Voltar do navegador** quando a ficha foi aberta
  pela lista (`marcarLeadAbertoDoRadar` / `veioDoRadar`): a lista volta já
  carregada e na mesma rolagem. Ação na ficha que chama `revalidatePath` faz o
  Next descartar essa cópia, e a lista volta atualizada.

## Status de cada mensagem e divergências (0039)

Cada mensagem nossa no WhatsApp tem um status: **pendente** (relógio),
**enviada** (um tique), **entregue** (dois tiques ou lida) ou **falhou**. Vem
do evento da própria mensagem, do evento `messages.update` (marque
`MESSAGES_UPDATE` no webhook da Evolution para receber ao vivo) e da
conferência em `/derma-lux/leads/divergencias`, que relê os últimos 7 dias
da Evolution e só faz o status andar para a frente.

Pendente e falhou não contam como "mandei": não tiram o lead de "nunca
abordado" nem entram em "WhatsApp novos hoje". "Já chamei por fora" continua
valendo para a cadência, mas aparece como "chamado por fora, sem
verificação".

A tela de divergências lista, sem corrigir nada: marca "por fora" sem
mensagem no WhatsApp do Radar, mensagem sem confirmação de entrega, mensagem
pendente ou recusada, e conversas que estão no WhatsApp e não entraram no
Radar.


## Envio pelo servidor (0043)

O Radar passou a ENVIAR, não só preparar. Antes, a mensagem saía pelo
WhatsApp Web aberto no navegador, e essa sessão caía toda hora (cada janela
nova virava outro aparelho, a janela expirava, o celular mostrava "Logged
out"; houve bloqueio por tentativas de vínculo e mensagens presas como
pendentes). Agora quem envia é o servidor, pela Evolution que já recebe as
mensagens: depois do toque, a tela pode fechar.

Tudo passa por `enviarWhatsApp()` (`src/lib/whatsapp/envio.ts`). Rotas:

| Rota | Para quê |
|---|---|
| `POST /api/whatsapp/enviar` | `{ leadId, texto, origem }` envia; `{ telefone, texto }` só para número de teste |
| `GET /api/whatsapp/enviar?leadId=` | envios do lead, se é primeiro contato, contador do dia, liberação |
| `GET /api/whatsapp/envios` | painel: configuração, últimos envios, registro |
| `POST /api/whatsapp/envios` | `acao: "status"` (confere tiques, só lê), `"liberar"`, `"config"` |

Autenticação: sessão de alguém da `lux_staff`, ou `Authorization: Bearer
<RADAR_ENVIO_TOKEN>` (Muse ou rotina chamando sem tela; sem a variável na
Vercel esse caminho fica desligado). Liberar e configurar só com sessão. A
chave da Evolution fica no servidor; nem ela nem o texto vão para o log.

**Travas, nesta ordem:**

1. **Liberação** (`wa_envio_config.liberado`, começa `false`): até liberar,
   só os números de teste recebem. Tela "Envios pelo WhatsApp".
2. **Lead**: sem telefone, sem WhatsApp, número errado, arquivado ou grupo
   não recebe.
3. **Anti-duplicado**: chave única = sha256(lead + número sem 9º dígito +
   texto normalizado + dia de SP). Mesmo texto para o mesmo número nas
   últimas 24 h volta como `ja_enviado`, com o registro original. Duas
   tentativas simultâneas: a segunda bate no `unique` e recebe o original.
4. **Pendente**: envio igual em `enviando`/`pendente` (a Evolution não
   respondeu, ou respondeu sem tique) bloqueia o mesmo texto até o tique
   chegar ou alguém conferir a conversa e liberar ("Conferi na conversa,
   liberar reenvio"; grava quem e por quê, solta a chave). Recusa definitiva
   da Evolution (4xx) vira `falhou`, solta a chave e permite tentar de novo.
5. **Limite do dia**: primeiro contato (lead sem nenhuma mensagem e sem
   "chamei por fora") só até `LIMITE_WHATSAPP_NOVOS` (20), somando os leads
   novos do dia, os envios de primeiro contato e o "+1 fora do app".
   Resposta em conversa existente não conta.

**Status de entrega.** A mensagem enviada entra em `wa_messages` na hora
(com a resposta da Evolution; a Evolution avisa envio pela API com o evento
SEND_MESSAGE, não MESSAGES_UPSERT). O status anda por qualquer caminho que
grave em `wa_messages` (webhook `messages.update`, conferência, backfill), e
o gatilho `wa_messages_status_para_envio` leva ao envio. Como o webhook hoje
só manda `messages.upsert`, a ficha e a fila conferem os tiques na Evolution
ao abrir (`atualizarStatusDosEnvios`: lê as 2 páginas mais recentes do
`findMessages`, onde a Evolution guarda o `MessageUpdate`). Ligando
MESSAGES_UPDATE (e SEND_MESSAGE) no webhook da Evolution, o status passa a
chegar sozinho (MESSAGES_UPDATE ligado em 21/12/2026). `lida` = READ/PLAYED;
`entregue` = DELIVERY_ACK. Sem tique, nunca aparece como entregue.

O tique do webhook anda também a linha de `wa_envios` com o mesmo id, o que
cobre o envio de teste (que não vira mensagem de lead). O tique pode chegar
antes da própria mensagem (visto em 21/12: entregue 0,4 s antes da linha
existir); por isso, depois de gravar mensagens nossas pelo webhook e logo
após cada envio, `aplicarTiquesGuardados` relê em `wa_webhook_events` os
`messages.update` dos últimos 2 dias para esses ids.

**Registro** (`wa_envios_log`): enviado, erro, bloqueado_duplicado,
bloqueado_pendente, bloqueado_limite, bloqueado_liberacao, bloqueado_lead,
liberado, config — com lead, horário, origem e motivo.

**Quem disparou** (`wa_envios.origem`): `manual`, `muse` ou `rotina`. A Muse
usa o mesmo login do dono: na tela ela se identifica no seletor "Quem
dispara" (ou abrindo o Radar com `?agente=muse`, que fica salvo no navegador).
Pelo token, a origem é `muse` ou `rotina`, nunca `manual`.

O risco de restrição do número continua o de um provedor não oficial (ver
"Risco de banimento"): o ganho é a sessão não cair, não um envio "oficial".

### Primeiro contato por especialidade

`primeiroContatoWhatsApp()` (`src/lib/leads/pitch-whatsapp.ts`) monta o
primeiro contato por regra, sem IA: "Laser CO2 Punto da marca Deka", uma
frase de uso para a especialidade, "a partir de R$ 1.300 (até 2 horas)", os
blocos da `TABELA_CO2` como "até X horas" em lista espaçada, entrega,
instalação e suporte, frete grátis na primeira locação. A ficha de lead nunca
abordado já abre com ele (a mensagem da IA fica a um toque), e a Fila do dia
o oferece em "Primeiro contato (WhatsApp)".

A especialidade vem só do campo Especialidade. Oftalmo (inclusive plástica
ocular/palpebral) → blefaroplastia; dermato → rejuvenescimento/resurfacing,
cicatrizes e lesões de pele; cirurgia plástica → rejuvenescimento e
cicatrizes; dentista/HOF → procedimentos da área. Vazia, com "validar", "ou",
"?" ou duas áreas diferentes → frase genérica, sem citar procedimento.
