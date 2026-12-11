# Autenticação e autorização

## Sistema

O frontend usa Supabase Auth com email/senha. O backend não mantém sessão própria nem utiliza cookies para utilizadores da aplicação.

O frontend obtém `access_token` da sessão Supabase e envia-o como bearer token a cada chamada.

## Login

`supabase.auth.signInWithPassword({ email, password })` é usado em `Dashboard.tsx`.

Não existe registo público no frontend nem reset de senha confirmado.

## Logout

O frontend chama `supabase.auth.signOut()`. A API revoga a sessão live quando o utilizador é desativado ou alterado.

## Backend

`requireUser` chama `supabase.auth.getUser(token)` com a service role client e depois:

1. consulta `app_profiles`;
2. consulta `user_devices`;
3. rejeita perfil em falta ou `disabled=true`;
4. regista a sessão Supabase da aplicação e rejeita sessões marcadas como revogadas;
5. calcula permissões pela interseção do role, ajustes individuais e planos activos de toda a hierarquia organizacional.

Na implementação da Fase 1, utilizadores sem `app_profiles` são rejeitados como "desativados ou não provisionados". Não existe mais fallback implícito para `viewer`. O perfil também deve ter um role conhecido e `disabled` booleano.

## Roles

| Role | Dispositivos | Operações administrativas |
| --- | --- | --- |
| developer | Todos | Todas |
| owner | Todos | Todas |
| manager | Atribuídos | Alertas; leitura geocercas |
| dispatcher | Atribuídos | Operações de leitura |
| viewer | Atribuídos | Operações de leitura |

No código, manager/dispatcher/viewer têm permissões diferentes principalmente por rotas explícitas. Exemplo: geofences só manager pode listar, mas não criar; alert ack permite manager.

## Protecção

- Backend filtra dispositivos em rotas REST e SSE.
- Roles sensíveis usam `requireRole`.
- RLS protege tabelas Supabase para chamadas autenticadas diretas.
- A API usa service role para operações que precisam combinar Auth e Traccar.

## Passwords

Passwords são geridas pelo Supabase. O backend exige mínimo de 12 caracteres ao criar utilizadores. Hash de password é responsabilidade do Supabase; não existe implementação própria no repositório.

## Tokens

O access token do Supabase é enviado ao backend. Não há JWT assinado localmente nem segredo JWT próprio no projecto.

## Secrets

`SUPABASE_SERVICE_ROLE_KEY` e `TRACCAR_PASSWORD` são server-only. O frontend deve incluir apenas `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

## Segurança/Riscos

- Falta validação de que IDs enviados em geofence/device operations pertencem ao utilizador autenticado antes de operações; role já restringe a developer/owner.
- RLS não está totalmente definido em `alerts` (tabela criada com RLS, sem policy encontrada).
- CORS permite todos os subdomínios `*.vercel.app`, além das origens explícitas.
- O campo `organization_id` não é usado para segregar tenants.
- A API limita pedidos autenticados por utilizador/rota e pedidos sem bearer válido por IP/rota. O login é feito directamente pelo Supabase Auth no frontend; estes limites da API não limitam tentativas no endpoint de autenticação do Supabase. Lockout e MFA continuam por validar.

## Revogação de sessões

- A migration `011_session_revocation.sql` adiciona o registo de sessões observadas pela API e o marcador de revogação por utilizador.
- O endpoint de encerramento revoga sessões observadas, rejeita access tokens anteriores ao marcador e fecha o canal SSE.
- Supabase refresh tokens não são apagados directamente pelo backend: sessões antigas ficam impedidas de voltar a aceder à API, mas não são fisicamente removidas do Auth. Uma sessão Supabase que nunca tenha sido observada pela API só será identificada quando fizer o primeiro pedido; access tokens emitidos antes do marcador continuam rejeitados.
- A migration 011 precisa de ser aplicada no Supabase antes de esta funcionalidade estar disponível.

## Planos, hierarquia e fail-closed

- Developer não é limitado por planos.
- As organizações existentes recebem `completo` pela migration 012.
- Uma organização sem plano activo, ou com qualquer antepassado suspenso/sem plano, não recebe permissões de módulo; a API devolve uma mensagem para contactar o suporte.
- Owner cria organizações-filhas com o plano da organização-mãe. Só Developer escolhe ou altera planos.
- Módulos e limites efectivos são a interseção/menor valor entre os planos da organização e de todos os antepassados.
- Os limites de veículos, utilizadores e organizações-filhas são verificados sobre a árvore inteira antes de uma criação/atribuição por Owner.
- Suspender uma organização bloqueia as filhas; as sessões live da árvore são invalidadas.
- Os presets de `user_permissions` são atalhos de permissões de utilizador, limitados pelos módulos e limites do plano da organização. Não são o plano comercial.

## Fase 4

- Contas desativadas são rejeitadas pelo backend e encerram o canal SSE.
- Developer pode gerir passwords e recuperação.
- Owner só pode gerir utilizadores da sua organização e não pode gerir developer.
- Existe endpoint para alterar password no Supabase Auth.
- Existe endpoint para enviar email de recuperação.
- O modal de utilizador permite encerrar as sessões de acesso.
