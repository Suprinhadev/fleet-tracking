# Ambiente de desenvolvimento

## Requisitos

- Windows ou Linux/macOS com Node.js >=20.
- npm.
- Docker Engine/Desktop.
- Conta Supabase.
- Instância Traccar acessível.

## Instalação

```powers
npm install
Set-Location web
npm install
Set-Location ..
```

## Backend

Criar `.env.local` a partir de `.env.example`. Valores reais devem permanecer fora do Git.

```text
PORT=3000
CORS_ORIGINS=http://localhost:3001
TRACCAR_API_URL=<url-interna-ou-publica>
TRACCAR_EMAIL=<utilizador>
TRACCAR_PASSWORD=<secret>
SUPABASE_URL=<url>
SUPABASE_SERVICE_ROLE_KEY=<secret>
SUPABASE_PASSWORD_RESET_REDIRECT_URL=https://your-frontend.example/reset-password
NOTIFICATION_EMAIL_WEBHOOK_URL=
NOTIFICATION_WHATSAPP_WEBHOOK_URL=
```

## Frontend

Criar `web/.env.local`:

```text
NEXT_PUBLIC_SUPABASE_URL=<url>
NEXT_PUBLIC_SUPABASE_ANON_KEY=<public-anon-key>
NEXT_PUBLIC_FLEET_API_URL=http://localhost:3000
NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=<optional-google-maps-javascript-api-key>
```

A chave Google Maps é opcional, pública no browser e incluída no build. Restringi-la por HTTP referrer e às APIs necessárias. Sem chave ou se o carregamento/autenticação falhar, o mapa usa Leaflet.

## Docker Traccar

```powers
docker compose config
docker compose up -d
docker compose ps
docker compose logs --tail=100 traccar database
```

`.env` na raiz deve definir `POSTGRES_PASSWORD`.

## Supabase

Numa base nova, aplicar migrations 001-016 pela ordem numérica. Numa base existente, nunca reaplicar às cegas: comparar o schema e o ledger primeiro. Neste projecto, o ledger contém apenas 001–007; os efeitos de 014 foram confirmados no catálogo e as colunas de 015/016 existem. Reconciliar antes de executar qualquer migration ou deployment; não inserir versões manualmente.

A migration 008 deixa os campos de organização nulos até ao mapeamento dos dados legados. Uma consulta de leitura em 2026-12-02 encontrou um Owner activo sem organização e duas atribuições sem organização. Em 2026-12-11, o utilizador reportou que a conta Owner era de teste e que a eliminou, juntamente com `teste 2`; as eliminações e o estado das atribuições não foram verificados independentemente. Confirmar que não restam atribuições órfãs; não fazer backfill automático sem política aprovada.

Adicionar às Redirect URLs permitidas do Supabase Auth o endereço da aplicação terminado em `/reset-password`. Em desenvolvimento, usar a origem/porta efectivamente escolhida pelo Next.js (por exemplo `http://localhost:3001/reset-password`); em produção, adicionar o domínio HTTPS publicado. O pedido público de recuperação usa a origem actual do frontend. `SUPABASE_PASSWORD_RESET_REDIRECT_URL` continua a configurar o redirect dos emails enviados pela API administrativa.

## Comandos

```powers
npm run dev
npm run build
npm test
npm start

Set-Location web
npm run dev
npm run build
npm start
```

## Builds Docker

```powers
docker build -t fleet-api .
docker compose -f compose.api.yaml up -d --build
docker compose -f compose.api.yaml ps
```

A imagem da API tem um healthcheck local em `/health`. Isto confirma que o processo HTTP responde, não que Traccar, Supabase ou webhooks estejam acessíveis.

## CI

`.github/workflows/ci.yml` corre em push e pull request para Node.js 20 e 22. Instala dependências a partir dos lockfiles, executa `npm test`, builds da API/frontend e um build da imagem Docker. O workflow não publica a aplicação nem requer segredos.

## Deployment de produção

O alvo escolhido é frontend na Vercel e API num VPS com Docker Compose/Caddy; o pacote está em `deploy/`. Use `app.<domínio>` e `api.<domínio>`, configure `CORS_ORIGINS` com a origem exacta do frontend e alinhe as Redirect URLs do Supabase. A API fica acessível apenas pela rede Docker e o Caddy publica 80/443.

O perfil opcional `self-hosted-traccar` inclui PostgreSQL e Traccar; sem esse perfil, configure `TRACCAR_API_URL` para a instância externa. A porta de dispositivos não é publicada até o protocolo/modelo real ser confirmado.

O serviço `traccar-backup` mantém dumps do PostgreSQL self-hosted em `deploy/backups/`, com retenção de 14 dias e restauro diário de verificação. Isto usa o disco do VPS e não substitui cópia off-site. Backups e restauros da base Supabase devem ser activados/testados no plano Supabase. Consulte `deploy/DEPLOYMENT_CHECKLIST.md`; nada foi publicado ou configurado com credenciais reais.

## Problemas conhecidos de instalação

- `.env.local` é obrigatório no backend; o arranque lança erro se variáveis obrigatórias estiverem ausentes.
- `compose.yaml` publica Traccar 5023 localmente, mas a compatibilidade real do protocolo não está confirmada.
- A porta 8082 é só local por bind.
- A API Compose usa `compose.api.yaml` com `.env.local`.
- Não existe script único que inicia frontend, backend e Traccar em simultâneo.
- Next.js pode escolher outra porta se 3001 estiver ocupada; actualizar `CORS_ORIGINS`.
