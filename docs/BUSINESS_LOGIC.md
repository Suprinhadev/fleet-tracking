# Regras de negócio

## Utilizadores e acesso

- `developer` é o único papel com acesso global e pode executar todas as operações administrativas implementadas.
- `owner` pode gerir a própria organização e descendentes e vê os veículos activos associados a essa árvore.
- `manager`, `dispatcher` e `viewer` só podem ver dispositivos presentes em `user_devices` e dentro da organização autorizada.
- Para `owner`, as organizações principal e cliente associadas a um veículo têm de pertencer à sua árvore organizacional.
- Atribuição é usada para filtrar dispositivos, posições, alertas, notificações e mensagens live.
- Uma conta bloqueada tem `disabled=true`; `blocked_until` nulo significa bloqueio indeterminado. Um bloqueio temporário termina automaticamente na data gravada, sem job de fundo. A duração máxima pela API é 365 dias.
- Bloquear/desbloquear invalida as sessões observadas e fecha o SSE. O utilizador não pode bloquear a própria conta nem contas `developer`; Developer e Owner actuam apenas dentro do âmbito permitido.
- A eliminação de utilizadores é lógica, exclusiva de Developer e exige motivo. Mantém o utilizador Auth, email, perfil e relações; a conta eliminada não pode iniciar sessão até ser restaurada por Developer. O próprio utilizador e contas `developer` não podem ser eliminados.
- `deleted_at` prevalece sobre bloqueio e expiração. Restaurar limpa os campos de eliminação/bloqueio, invalida sessões e mantém os dados relacionados.
- Alterar atribuições também envia uma invalidação SSE com `accessChanged`, e o frontend recarrega.
- As colunas da migration `015_account_lifecycle.sql` foram confirmadas no schema remoto, mas a consulta ao ledger não mostrou a versão 015. A aplicação de `014` não foi confirmada independentemente. Não reaplicar migrations nem alterar o ledger manualmente.
- Permissões efectivas são limitadas pelo role, ajustes individuais e planos activos de todos os antepassados. Sem plano activo, módulos são bloqueados; Developer ignora os limites do plano.
- O plano da organização-mãe limita módulos e quotas de toda a árvore. Suspender uma organização suspende o acesso das filhas.
- Owner cria organizações-filhas com o plano da organização-mãe; só Developer escolhe ou altera planos.
- Limites de veículos, utilizadores e organizações-filhas são contados no total da árvore ao criar recursos por Owner.
- Planos comerciais são limites por organização; presets são atalhos de permissões de utilizador, nunca substituem o plano.
- Arquivar uma organização é reversível e não apaga registos. Apenas a organização seleccionada é marcada como arquivada; o seu estado passa a suspenso, bloqueando o acesso de toda a árvore. As filhas e os dados permanecem inalterados. Restaurar repõe o estado anterior e volta a permitir acesso se esse estado era activo. Owner pode arquivar descendentes, mas não a própria organização principal, para evitar auto-bloqueio.

## Estado do veículo

O estado operacional é derivado da posição e dos atributos recebidos:

- `offline`: não existe posição ou a última posição tem mais de 30 minutos.
- `stale`: timestamp ausente, futuro ou com mais de 10 minutos (até 30 minutos).
- `unknown`: coordenadas, velocidade ou ignição sem dados fiáveis.
- `moving`: velocidade >0.5 nós ou `motion=true`.
- `parked`: velocidade entre 0 e 0.5 nós com ignição desligada.
- `idle`: velocidade entre 0 e 0.5 nós com ignição ligada.

O frontend usa a mesma semântica em `position-state.ts`.

## Bloqueio de motor

`engineStop` é permitido apenas se:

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

## Auditoria

São auditadas:

- criação, edição, remoção, atribuição e agrupamento de veículos;
- criação/edição, bloqueio/desbloqueio, eliminação/restauração de utilizadores, permissões, passwords, recuperação e revogação de sessões;
- alterações de organizações e planos;
- criação/remoção de geocercas;
- pedidos de motor stop/resume;
- mudanças de status de alertas.

Developer pode consultar a auditoria global; Owner fica limitado à sua árvore organizacional e às próprias entradas históricas ainda sem organização associada. A API redige valores de IMEI, chassis, SIM, email, telefone, NUIT, URLs e credenciais nos detalhes. Novas alterações de veículos guardam os nomes dos campos alterados, não os valores.

A escrita de auditoria não é transacional com a operação principal; falhas são registadas no log da API e não revertem a operação.

## Decisões que não devem ser quebradas

- Não substituir Traccar como fonte de posições sem equivalência funcional.
- Não expor service-role key no frontend.
- Não remover filtros por dispositivo em endpoints live/REST.
- Não reinterpretar como movimento uma posição sem velocidade confiável.
- Não enviar engineStop sem a validação server-side.
- Não reaplicar alertas resolved.
- Não considerar notificação web entregue apenas porque foi criado o job.
