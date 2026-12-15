-- Transcrição dos áudios do WhatsApp antes da análise da IA.
--
-- Antes, áudio entrava na análise só como "[áudio]", e a IA julgava sem
-- saber o que foi dito. Agora, antes de analisar um lead, os áudios dele
-- ainda sem texto são transcritos (Groq, whisper-large-v3-turbo) e o texto
-- entra na conversa que a IA lê.
--
-- transcricao_erro marca o áudio que não deu para transcrever (a Evolution
-- não guarda mais o arquivo, por exemplo), para não tentar de novo a cada
-- análise.
--
-- Pode rodar de novo sem efeito.

alter table wa_messages add column if not exists transcricao text;
alter table wa_messages add column if not exists transcricao_em timestamptz;
alter table wa_messages add column if not exists transcricao_erro text;

-- Acha rápido os áudios de um lead que ainda esperam transcrição.
create index if not exists wa_messages_audio_sem_transcricao
  on wa_messages (lead_id, sent_at desc)
  where message_type = 'audio' and transcricao is null and transcricao_erro is null;
