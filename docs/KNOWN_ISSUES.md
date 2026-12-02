# Problemas conhecidos

## Confirmados

### Fase 1: associação de dados pendente

A aplicação das migrations 008/009 foi reportada pelo utilizador. Uma consulta de leitura em 2026-12-02 encontrou um Owner activo sem `organization_id` e duas atribuições `user_devices` sem organização; os veículos activos tinham organização. O novo backend falha fechado sem organização, pelo que esse Owner perderá acesso após deployment. Confirmar a organização correcta antes de deployment; não fazer backfill sem aprovação da política e do alvo.

### Fase 3: validação/configuração pendente

O utilizador confirmou a aplicação das migrations 010, 011 e 012. Ainda dependem de configuração os planos/permissões reais e de validação a hierarquia, quotas e revogação de sessões.

### Revogação global de sessões

A migration 011 e o backend bloqueiam access tokens anteriores ao marcador e sessões da aplicação já observadas, além de fechar o SSE. Os refresh tokens não são apagados fisicamente no Supabase Auth; sessões nunca observadas pela API não podem ser identificadas até fazerem uma chamada. O utilizador confirmou que a migration 011 foi aplicada, mas a revogação real ainda não foi validada.

### Migrations de sessão e hierarquia de planos

O utilizador confirmou que as migrations 011 e 012 foram executadas. A migration 012 atribui `completo` às organizações existentes; os IDs e relações do ambiente remoto não foram confirmados. Revogação, herança e quotas ainda não foram validadas com dados reais.

### Eliminação lógica de veículos

A aplicação da migration 013 foi reportada pelo utilizador, mas não foi verificada independentemente. Confirmar no Supabase de teste/producção que `deleted_at`/`deleted_by` existem antes de validar o fluxo. A migration não deve ser reaplicada; o rollback correspondente só serve para reverter a alteração e não deve ser executado neste momento.

### Funcionalidades SaaS ainda por validar ou implementar

Organizações, grupos, planos, permissões granulares e intervalos de viagens existem no código, mas dependem de validação das migrations e dos dados reais. A ficha `/veiculos/:id` e os separadores Resumo, Viagens, Alertas e Auditoria estão implementados no frontend, mas ainda precisam de validação visual autenticada e com dados reais do Traccar. Revendedores continuam por implementar.

### Exportação PDF dependente do navegador

O PDF do relatório de viagens usa a impressão do navegador e a opção “Guardar como PDF”; a paginação e o aspecto final ainda precisam de validação visual nos navegadores suportados.

### Deployment por componente

A API foi actualizada na VPS em 2026-11-29 através de uma imagem Docker dedicada; o frontend Vercel não foi publicado nem validado nesta alteração. Não existe deployment automático no workflow de CI.

### Integração externa não validada

O endpoint `/health` da API actualizada respondeu `ok`, com Traccar e base de dados `ok`. Os fluxos de posições, comandos, geocercas e webhooks ainda não foram validados integralmente em produção.

### Validação autenticada das rotas administrativas

Após o deployment, `/api/plans`, `/api/organizations` e `/api/audit` deixaram de responder `404` e exigem bearer token (`401` sem autenticação). O utilizador confirmou no browser a criação de uma organização e a sua atribuição durante a criação de um utilizador. A listagem paginada da auditoria ainda não foi confirmada explicitamente.

### Histórico de migrations divergente

Consultas somente de leitura confirmaram no schema remoto os campos de ciclo de vida da migration 015 e de arquivo da 016; o ledger consultado contém apenas 001–007. Para 014, os efeitos de segurança estão presentes: RLS activo em 16 tabelas, sem policies/grants para os papéis de browser e sem privilégios de sequência. Não reaplicar migrations nem alterar o ledger para reconciliá-lo. O código que usa os campos da 015/016 está commitado localmente, mas não foi publicado.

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

O WebSocket Traccar reconecta. O frontend SSE não implementa reconexão explícita após fechamento sem reload/erro.

### Cache em processo

Relatórios ficam em cache local por 15 segundos e não são partilhados entre instâncias.

### Fallback visual de mapa

Sem posição válida, o mapa usa uma coordenada fixa em Maputo. Isto é funcionalmente uma indicação visual estática e não deve ser interpretada como posição actual.

### Configuração de dispositivo pendente

README indica que o protocolo, porta, transport, APN e dados do rastreador físico ainda não estão confirmados.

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

O código local aceita origens exactas de `CORS_ORIGINS`; origens de preview Vercel têm de ser adicionadas explicitamente. A lista configurada no ambiente remoto não foi verificada.

### Comando engine resume

Não há validação server-side equivalente para resume. Requer revisão do modelo de risco.

### Geocercas

A API local filtra a leitura por dispositivos autorizados e valida os dispositivos em criação/atribuição. A comunicação com Traccar e a autorização em produção ainda requerem validação integrada.

### Diretório build

Executar builds cria `dist/` e `web/.next/`, ambos ignorados pelo Git.

### Secretos já presentes

Não existem valores reais confirmados nos ficheiros `*.example`, mas `.env` e `.env.local` devem ser auditados manualmente antes de partilha. Não foram lidos.

### Notificação delivery

Há uma janela em que job pode estar `processing` após falha de processo. Lease recupera apenas ao início de `processNotificationDeliveries`.
