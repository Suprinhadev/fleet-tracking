# Regras de negócio

## Utilizadores e acesso

- `developer` é o único papel com acesso global e pode executar todas as operações administrativas implementadas.
- `owner` pode gerir a própria organização e descendentes e vê os veículos activos associados a essa árvore.
- `manager`, `dispatcher` e `viewer` só podem ver dispositivos presentes em `user_devices` e dentro da organização autorizada.
- A criação administrativa de contas aceita apenas `owner` e `manager`; só Developer ou Owner autorizado podem criar. A API nega a rota a Manager independentemente das permissões individuais. Contas existentes `dispatcher` e `viewer` permanecem válidas e editáveis.
- A interface sugere o preset `completo` para Owner e `operacional` para Manager. `completo` só é oferecido ao criar Owner; a migration `018_owner_permission_preset.sql` acrescenta `users.manage` a esse preset e foi confirmada pelo utilizador como aplicada no remoto em 2026-12-05. Os presets de permissões não substituem o plano comercial da organização.
- Para `owner`, as organizações principal e cliente associadas a um veículo têm de pertencer à sua árvore organizacional.
- Atribuição é usada para filtrar dispositivos, posições, alertas, notificações e mensagens live.
- Uma conta bloqueada tem `disabled=true`; `blocked_until` nulo significa bloqueio indeterminado. Um bloqueio temporário termina automaticamente na data gravada, sem job de fundo. A duração máxima pela API é 365 dias.
- Bloquear/desbloquear invalida as sessões observadas e fecha o SSE. O utilizador não pode bloquear a própria conta nem contas `developer`; Developer e Owner actuam apenas dentro do âmbito permitido.
- A eliminação de utilizadores é lógica, exclusiva de Developer e exige motivo. Mantém o utilizador Auth, email, perfil e relações; a conta eliminada não pode iniciar sessão até ser restaurada por Developer. O próprio utilizador e contas `developer` não podem ser eliminados.
- `deleted_at` prevalece sobre bloqueio e expiração. Restaurar limpa os campos de eliminação/bloqueio, invalida sessões e mantém os dados relacionados.
- Alterar atribuições também envia uma invalidação SSE com `accessChanged`, e o frontend recarrega.
- O ledger remoto consultado contém apenas 001–007. Os efeitos de segurança de 014 e as colunas de 015/016 existem no schema, mas as versões não estão registadas. Não reaplicar migrations nem alterar o ledger manualmente.
- Permissões efectivas são limitadas pelo role, ajustes individuais e planos activos de todos os antepassados. Sem plano activo, módulos são bloqueados; Developer ignora os limites do plano.
- O plano da organização-mãe limita módulos e quotas de toda a árvore. Suspender uma organização suspende o acesso das filhas.
- Owner cria organizações-filhas com o plano da organização-mãe; só Developer escolhe ou altera planos.
- O código inclui quota transaccional de Owner para veículos, utilizadores e organizações-filhas e depende das RPCs em `docs/drafts/020_atomic_organization_quotas.sql`. O utilizador reportou a execução deste SQL no Supabase em 2026-12-11, mas não sabe se já tinha sido aplicado. A presença e as permissões das RPCs não foram verificadas independentemente; não voltar a executar sem primeiro confirmar o estado remoto por leitura.
- Planos comerciais são limites por organização; presets são atalhos de permissões de utilizador, nunca substituem o plano.
- Arquivar uma organização é reversível e não apaga registos. Apenas a organização seleccionada é marcada como arquivada; o seu estado passa a suspenso, bloqueando o acesso de toda a árvore. As filhas e os dados permanecem inalterados. Restaurar repõe o estado anterior e volta a permitir acesso se esse estado era activo. Owner pode arquivar descendentes, mas não a própria organização principal, para evitar auto-bloqueio.

## Estado do veículo

O estado operacional é derivado da posição e dos atributos recebidos:

- `offline`: sem posição ou com a última posição há mais de 30 minutos quando o Traccar não indica ligação online.
- `stale`: timestamp ausente, futuro ou com mais de 10 minutos (até 30 minutos), excepto quando o dispositivo está online no Traccar.
- `unknown`: coordenadas, velocidade ou ignição sem dados fiáveis.
- `moving`: velocidade >0.5 nós ou `motion=true`.
- `parked`: velocidade entre 0 e 0.5 nós, sem movimento; ignição desligada ou atributo de ignição ausente. Se o Traccar indicar ligação online, uma posição estacionária continua classificada como “Parado” mesmo quando o `fixTime` tem mais de 10 minutos; a interface indica que o estado se baseia na última leitura GPS. Sem ignição reportada, “Parado” descreve a posição GPS, não confirma que o motor esteja desligado.
- `idle`: velocidade entre 0 e 0.5 nós com ignição ligada.

Sem posição, um dispositivo online fica `unknown`; sem ligação online fica `offline`. Uma leitura GPS recente continua a determinar o movimento mesmo que o estado de ligação seja offline. Estado de movimento e frescura GPS são apresentados separadamente. A ligação online, por si só, não prova que o rastreador esteja a enviar novas posições.

## Bloqueio de motor

`engineStop` exige confirmação `CONFIRMAR` e motivo para todos os papéis autorizados. Para `developer`, a API e a interface não aplicam as verificações de posição/velocidade abaixo. Para `owner`, o comando só é permitido se:

- existir uma posição recente;
- a posição tiver no máximo 10 minutos;
- o timestamp não estiver no futuro;
- a velocidade existir, for finita e não negativa;
- a velocidade não exceder 0.5 nós;
- o atributo `motion` não indicar movimento.

Além desta validação, o body exige `confirmation="CONFIRMAR"`. `engineResume` não executa esta validação de movimento/posição no backend.

Recomendação: não alterar estas limitações sem validação física do protocolo e do veículo.

## Alertas

- Estado inicial: `open`.
- `open -> acknowledged` permitido.
- `open -> resolved` permitido.
- `acknowledged -> resolved` permitido.
- `resolved -> acknowledged` é bloqueado.
- A resolução não pode reabrir um alerta.
- A configuração de limites de velocidade fica na aba Alertas, separada das ocorrências. O formulário de criação fica recolhido até o utilizador clicar para criar e lista apenas tipos configuráveis implementados. O limite explícito por veículo prevalece sobre o do grupo; sem limite explícito, aplica-se o padrão global do Traccar. A edição do veículo apresenta uma regra explícita do veículo/grupo ou informa “Sem alertas configurados”, com atalho apenas quando permitido.

`acknowledged_by` só é preenchido na transição aberta para reconhecida. `resolved` não exige campos próprios de resolução além do status.

## Notificações

- Cada evento Traccar gera no máximo uma notificação por `event_id`.
- Tipos offline recebem título específico.
- Outros eventos recebem título "Novo alerta".
- Notificações são in-app, email e WhatsApp conforme configuração.
- Administradores veem todas; utilizadores veem as notificações dos seus dispositivos.
- Marcar como lida exige acesso ao dispositivo.

## Webhooks

- Timeout de 10 segundos.
- Processamento independente por canal.
- HTTP não 2xx ou erro de rede gera retry.
- Tentativas: 1, 2, 3, 4, 5.
- Retry após 1, 5, 15 e 60 minutos.
- Quinta falha passa a `failed`.
- Jobs com lease vencido podem ser recuperados.

## Viagens

- Datas são aceitas apenas como ISO com timezone offset ou UTC.
- Device ID deve ser positivo.
- A normalização marca viagem inválida se houver:
  - ID do veículo inválido;
  - intervalo inválido;
  - distância ou duração ausente;
  - distância/duração/velocidade negativa;
  - duração zero;
  - média maior que uma velocidade máxima positiva.
- Velocidade média ausente permanece desconhecida; velocidade máxima `0` representa telemetria sem máximo registado e é apresentada como desconhecida, não como valor real.
- Relatórios inválidos são excluídos dos totais.

## Geocercas

- Nome mínimo 2 caracteres e máximo 100.
- Área mínima 8 e máxima 10.000 caracteres.
- A criação exige pelo menos um device ID.
- Falha ao atribuir geocerca remove a geocerca criada numa tentativa de cleanup.
- Se o cleanup falhar, o sistema informa que a geocerca pode existir sem atribuição.
- Círculos/polígonos são definidos em WKT consumido pelo Traccar.

## Veículos

- Nome mínimo 2 e máximo 100.
- Matrícula obrigatória ao criar e editar.
- IMEI mínimo 8 e máximo 30.
- Ano entre 1900 e 2100.
- Nome, marca, modelo, proprietário e cor têm limites validados pela API.
- Matricula e IMEI possuem índices únicos no Supabase.
- Operações de veículo são administrativas: developer/owner.
- Eliminar veículo marca `deleted_at`/`deleted_by`, sem remover o dispositivo do Traccar nem o histórico. Apenas Programador pode consultar/restaurar eliminados; o fluxo requer migration 013.
- Limites opcionais de velocidade aceitam inteiros de 1–300 km/h. O limite individual prevalece sobre o do grupo; sem ambos, fica activo o padrão global do Traccar. A API converte km/h para nós no atributo `speedLimit` do dispositivo. A migration 019 foi confirmada pelo utilizador como aplicada no remoto em 2026-12-05.

## Eventos de condução

- O Traccar documenta eventos de excesso de velocidade e limiares globais para aceleração/travagem; a aplicação só configura o limite de velocidade por veículo/grupo.
- Curvas bruscas e má condução não são prometidas: o evento depende do protocolo, firmware e dados reportados pelo rastreador. O modelo TK-903 informado ainda não teve protocolo/firmware confirmados no ambiente.

## Auditoria

São auditadas:

- criação, edição, remoção, atribuição e agrupamento de veículos;
- criação/edição, bloqueio/desbloqueio, eliminação/restauração de utilizadores, permissões, passwords, recuperação e revogação de sessões;
- alterações de organizações e planos;
- criação/remoção de geocercas;
- pedidos de motor stop/resume;
- mudanças de status de alertas.

Developer pode consultar a auditoria global. Owner vê ações próprias e ações registadas na sua árvore organizacional. Manager e Dispatcher só acedem com `audit.view`, limitados às próprias ações e a registos associados aos veículos atribuídos; Viewer não tem acesso. O servidor aplica o escopo antes da paginação. A API redige valores de IMEI, chassis, SIM, email, telefone, NUIT, URLs e credenciais nos detalhes. Novas alterações de veículos guardam os nomes dos campos alterados, não os valores.

A escrita de auditoria não é transacional com a operação principal; falhas são registadas no log da API e não revertem a operação.

## Decisões que não devem ser quebradas

- Não substituir Traccar como fonte de posições sem equivalência funcional.
- Não expor service-role key no frontend.
- Não remover filtros por dispositivo em endpoints live/REST.
- Não reinterpretar como movimento uma posição sem velocidade confiável.
- Não remover a validação server-side de `engineStop` para `owner`; apenas `developer` pode ignorar as verificações de telemetria, mantendo confirmação, motivo e auditoria.
- Não reaplicar alertas resolved.
- Não considerar notificação web entregue apenas porque foi criado o job.
