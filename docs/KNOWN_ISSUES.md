# Problemas conhecidos

## Confirmados

### Fase 1: associação de dados pendente

A aplicação das migrations 008–019 foi confirmada pelo utilizador; atribuir organizações aos dados legados continua pendente. Uma consulta de leitura em 2026-12-02 encontrou um Owner activo sem `organization_id` e duas atribuições `user_devices` sem organização; os veículos activos tinham organização. Em 2026-12-11, o utilizador identificou o Owner como uma conta de teste e reportou que a eliminou, juntamente com a conta `teste 2`. Esta eliminação e o estado das duas atribuições não foram verificados independentemente; confirmar que não restam atribuições órfãs antes de considerar o problema resolvido.

### Fase 3: validação/configuração pendente

O utilizador confirmou a aplicação das migrations 010, 011 e 012. Ainda dependem de configuração os planos/permissões reais e de validação a hierarquia e revogação de sessões. Em 2026-12-11, o utilizador reportou que executou `docs/drafts/020_atomic_organization_quotas.sql` no Supabase, sem saber se já tinha sido aplicada anteriormente. A presença e as permissões das RPCs não foram verificadas independentemente; não voltar a executar o SQL sem primeiro confirmar o estado remoto por leitura.

### Revogação global de sessões

A migration 011 e o backend bloqueiam access tokens anteriores ao marcador e sessões da aplicação já observadas, além de fechar o SSE. Os refresh tokens não são apagados fisicamente no Supabase Auth; sessões nunca observadas pela API não podem ser identificadas até fazerem uma chamada. O utilizador confirmou que a migration 011 foi aplicada, mas a revogação real ainda não foi validada.

### Migrations de sessão e hierarquia de planos

O utilizador confirmou que as migrations 011 e 012 foram executadas. A migration 012 atribui `completo` às organizações existentes; os IDs e relações do ambiente remoto não foram confirmados. Revogação, herança e quotas ainda não foram validadas com dados reais.

### Eliminação lógica de veículos

A aplicação da migration 013 está incluída na confirmação do utilizador de que 008–019 estão aplicadas. Não reaplicar; validar o fluxo de eliminação lógica separadamente.

### Funcionalidades SaaS ainda por validar ou implementar

Organizações, grupos, planos, permissões granulares e intervalos de viagens existem no código, mas dependem de validação das migrations e dos dados reais. A ficha `/veiculos/:id` e os separadores Resumo, Viagens, Alertas e Auditoria estão implementados no frontend, mas ainda precisam de validação visual autenticada e com dados reais do Traccar. Revendedores continuam por implementar.

### Exportação PDF dependente do navegador

O PDF do relatório de viagens usa a impressão do navegador e a opção “Guardar como PDF”; a paginação e o aspecto final ainda precisam de validação visual nos navegadores suportados.

### Deployment por componente

A API foi actualizada na VPS em 2026-11-29 através de uma imagem Docker dedicada; o frontend Vercel não foi publicado nem validado nesta alteração. Não existe deployment automático no workflow de CI.

### Integração externa não validada

O endpoint `/health` da API actualizada respondeu `ok`, com Traccar e base de dados `ok`. Os fluxos de posições, comandos, geocercas e webhooks ainda não foram validados integralmente em produção.

### Validação autenticada das rotas administrativas

Após o deployment, `/api/plans`, `/api/organizations` e `/api/audit` deixaram de responder `404` e exigem bearer token (`401` sem autenticação). O utilizador confirmou no browser a criação de uma organização e a sua atribuição durante a criação de um utilizador. A listagem paginada e os novos escopos de auditoria estão implementados apenas localmente no branch `audit-scope`; ainda não foram validados nem publicados.

### Escopo histórico da auditoria e Owner sem organização

No branch local `audit-scope`, os registos históricos de `action_audit` sem `organization_id` não podem ser associados à árvore de organizações: o Developer vê a auditoria global, enquanto um Owner vê apenas as próprias ações entre esses registos; as ações sem organização dos restantes utilizadores ficam invisíveis ao Owner.

Um Owner sem `organization_id` só vê as próprias ações na auditoria. As rotas de veículos e geocercas falham fechadas sem escopo organizacional, pelo que esse Owner não recebe veículos nem geocercas por esse escopo. A alteração está local e ainda não foi publicada.

### Histórico de migrations divergente

O utilizador confirmou em 2026-12-05 que as migrations 008–019 estão aplicadas no remoto e que não há migrations pendentes. Uma consulta anterior ao ledger encontrou apenas 001–007, pelo que a divergência do histórico deve ser reconciliada separadamente; não reaplicar migrations nem editar o ledger manualmente. Consultas somente de leitura confirmaram os efeitos de segurança de 014 e os campos de 015/016.

O arquivo reversível de organizações depende dos campos da 016, cuja presença foi confirmada, mas o registo de migration não. Antes de publicar a API, reconciliar o histórico por procedimento seguro e autorizado; não executar novamente a migration.

### Verificações de health dependem dos serviços reais

`GET /health` consulta Traccar e a base de dados e devolve apenas estados. Os resultados de integração dependem das ligações reais e ainda não foram validados neste ambiente.

### Cobertura de testes end-to-end limitada

Playwright cobre o login simulado e a navegação pelas secções não destrutivas em desktop e 375 px. A API, Supabase e tiles do mapa são simulados: os testes não cobrem Express routes, Supabase RLS real, login/logout contra o fornecedor, WebSocket, nem integrações externas.

O workflow de CI executa testes unitários e builds em Node 20/22, build de container e testes E2E em Node 22. A execução GitHub Actions `46743242292`, no commit `6b0b8cc`, passou em todos os jobs. O workflow não faz deployment de produção.

### Backups dependentes do fornecedor e do destino

O perfil `self-hosted-traccar` prepara dump/restauro diário da base PostgreSQL do Traccar no disco local do VPS, com retenção de 14 dias. A base Supabase é gerida pelo fornecedor: backups/PITR e teste de restauro precisam de ser configurados no plano/projecto. Cópia off-site dos dumps locais ainda não está definida; o disco do mesmo VPS não protege contra perda do servidor.
### Recuperação pública de senha por validar

O frontend solicita o email de recuperação e a rota `/reset-password` actualiza a senha usando a sessão Supabase. O redirect deve estar permitido nas Redirect URLs do Supabase Auth para cada origem (local e produção); envio/recepção de email e conclusão do fluxo ainda não foram validados com um projecto Supabase real.

### Transações distribuídas

Criação/edição de veículos altera Traccar e Supabase em chamadas separadas. Falhas podem deixar diferenças entre sistemas.

### Auditoria não transacional

Falha ao escrever `action_audit` é apenas registada no console.

### SSE reconecta manualmente

O WebSocket Traccar reconecta automaticamente. A ligação SSE da aplicação também tenta reconectar após fechamentos e mantém heartbeat a cada 15 segundos. O polling REST a cada 10 segundos continua como fallback.

### Cache em processo

Relatórios ficam em cache local por 15 segundos e não são partilhados entre instâncias.

### Fallback visual de mapa

Sem posição válida, o mapa usa uma coordenada fixa em Maputo. Isto é funcionalmente uma indicação visual estática e não deve ser interpretada como posição actual.

### Configuração de dispositivo pendente

O Compose fixa Traccar `6.17.0`. README indica que o protocolo, porta, transport, APN, firmware e dados do rastreador físico ainda não estão confirmados. O modelo informado é TK-903, mas isso por si só não confirma o protocolo nem a compatibilidade com eventos de condução.

Os limites de velocidade por veículo/grupo usam `attributes.speedLimit` do Traccar, convertido de km/h para nós. A coluna da migration `019_vehicle_speed_limits.sql` foi confirmada no Supabase por consulta read-only. Uma consulta ao registo de auditoria mostrou actualizações de veículo com `changedFields` vazio, enquanto o limite do veículo consultado permanecia nulo; isto é consistente com a API remota ainda não ter a versão que persiste `speedLimitKmh`. O backend precisa de ser actualizado antes de esperar persistência; não foi feito deployment. As operações em Supabase e Traccar são distribuídas e não transacionais, podendo exigir reconciliação manual após falhas parciais.

O Traccar documenta limiares globais de aceleração/travagem, mas não foi confirmada a geração de eventos de curva brusca nem o suporte do TK-903. Validar protocolo, firmware, configuração do servidor e dados reais antes de habilitar/promover esses eventos.

### Compose publica porta candidata

`compose.yaml` publica 5023 localmente, mas não confirma que é o protocolo da unidade real.

## Suspeitas/Revisão manual necessária

### Utilizador sem perfil

`getAppUser` atribui fallback `viewer` quando `profile` é nulo mas `assignments` não dá erro. Deve confirmar-se se todo utilizador Supabase é provisionado por `app_profiles`.

### RLS dos alertas

A migration ativa RLS em `alerts` mas não define policy direta. A API é permitida pelo service role, mas acesso direct do cliente não foi confirmado.

### RLS de organização

O backend aplica escopo organizacional em rotas administrativas; políticas RLS e isolamento multi-tenant não foram validados contra a base remota.
A migration 014 não consta no ledger, embora os seus efeitos de RLS/revogação de privilégios tenham sido confirmados por leitura no Supabase.

### CORS em produção

A API exige origens exactas em `CORS_ORIGINS`; o domínio de produção informado é `https://fleettrackmz.vercel.app`. Previews Vercel ficam bloqueados, excepto se uma origem exacta for explicitamente configurada. O valor informado para o VPS continua `http://localhost:5173`; não foi alterado nem verificado remotamente.

### Rate limiting por processo

O branch local `rate-limit` limita pedidos por identidade e rota, mas usa armazenamento em memória do processo: contadores reiniciam com a API e não são partilhados entre réplicas. `/api/reports/trips` usa 1200 pedidos/minuto por utilizador/rota porque a interface consulta cada veículo e o plano maior admite 500; os outros limites estão descritos em `docs/BACKEND.md`. A API não tem rota de login; os limites locais não substituem rate limiting do Supabase Auth. O Compose preparado para produção define `TRUST_PROXY=1` para o salto Caddy→API, mas a configuração efectiva no VPS não foi verificada.

### Comando engine resume

Não há validação server-side equivalente para resume. Requer revisão do modelo de risco.

### Geocercas

A API local filtra a leitura por dispositivos autorizados e valida os dispositivos em criação/atribuição. A comunicação com Traccar e a autorização em produção ainda requerem validação integrada.
O vínculo de geocercas ao veículo usa chamadas individuais a `/api/permissions`; uma falha numa atribuição elimina a geocerca criada antes do vínculo, quando o cleanup do Traccar também for bem-sucedido. Gestores recebem apenas geocercas associadas aos veículos que lhes estão atribuídos.

### Grupos de veículos

A interface permite selecionar veículos na criação e editar nome, descrição e membros. A API deduplica IDs e rejeita veículos que já pertencem a outro grupo. A aplicação remota da migration `017_vehicle_group_unique_members.sql` foi confirmada pelo utilizador em 2026-12-05; não está pendente.

### Preset Completo para Owners

A migration `018_owner_permission_preset.sql` acrescenta `users.manage` ao preset de permissões `completo`, usado por defeito na criação de Owner. A aplicação remota foi confirmada pelo utilizador em 2026-12-05; não está pendente.

### Diretório build

Executar builds cria `dist/` e `web/.next/`, ambos ignorados pelo Git.

### Secretos já presentes

Não existem valores reais confirmados nos ficheiros `*.example`, mas `.env` e `.env.local` devem ser auditados manualmente antes de partilha. Não foram lidos.

### Notificação delivery

Há uma janela em que job pode estar `processing` após falha de processo. Lease recupera apenas ao início de `processNotificationDeliveries`.
