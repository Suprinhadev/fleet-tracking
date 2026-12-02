# Checklist de deployment — AIConnect Fleet Tracking

## Estado

Este pacote prepara a topologia Vercel + VPS Docker/Caddy. Não publica serviços, não altera DNS/firewall e não lê nem cria credenciais reais.

## 1. Domínios e frontend Vercel

- [ ] Escolher os domínios finais. Exemplos usados nos ficheiros de exemplo: `app.example.com` e `api.example.com`.
- [ ] Apontar `api.<domínio>` para o IP público do VPS.
- [ ] Associar `app.<domínio>` ao projecto Vercel e confirmar DNS/TLS na Vercel.
- [ ] Configurar na Vercel `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` e `NEXT_PUBLIC_FLEET_API_URL=https://api.<domínio>`.
- [ ] Nunca colocar `SUPABASE_SERVICE_ROLE_KEY`, password Traccar ou passwords de banco na Vercel/frontend.
- [ ] Actualizar `CORS_ORIGINS` no ficheiro `api.env` para a origem exacta `https://app.<domínio>`.
- [ ] Lembrar que subdomínios do mesmo domínio continuam a ser origens CORS diferentes; a allowlist da API continua necessária.
- [ ] Configurar no Supabase a Site URL e Redirect URL `https://app.<domínio>/reset-password`.
- [ ] Incluir em `CORS_ORIGINS` apenas origens exactas necessárias. Previews `*.vercel.app` não são aceites automaticamente e cada preview autorizado tem de ser configurado explicitamente.

## 2. Preparar o VPS sem publicar

1. Instalar Docker Engine e Docker Compose num VPS Linux suportado.
2. Clonar o repositório para um directório dedicado e entrar em `deploy/`.
3. Copiar `.env.example` para `.env` e `api.env.example` para `api.env`.
4. Preencher os ficheiros directamente no servidor/gestor de segredos, nunca no chat nem no Git.
5. Se o volume PostgreSQL já existir, confirmar que `POSTGRES_PASSWORD` corresponde à password actual; alterar a variável não roda a password dentro de uma base já inicializada.
6. Se o Traccar for self-hosted, manter `TRACCAR_API_URL=http://traccar:8082` e usar o perfil:

   ```sh
   docker compose --profile self-hosted-traccar config --quiet
   ```

7. Se o Traccar for externo, definir `TRACCAR_API_URL` para a origem real e não activar o perfil `self-hosted-traccar`.
8. Validar o Compose sem iniciar serviços:

   ```sh
   docker compose config --quiet
   ```

9. Confirmar que `deploy/.env` e `deploy/api.env` não estão versionados; não imprimir nem partilhar os valores.

## 3. Rede e firewall

- [ ] Permitir TCP 80/443 e, se usado, UDP 443 para o Caddy.
- [ ] Manter a porta 8082 do Traccar ligada apenas a `127.0.0.1`; usar túnel SSH para administração.
- [ ] A base PostgreSQL não publica portas no host e só está na rede Docker backend.
- [ ] O endpoint da API não publica porta no host; só serviços nas redes Docker partilhadas conseguem alcançá-lo (Caddy na `proxy`; Traccar/backup na `backend`).
- [ ] O protocolo/porta do rastreador físico ainda não foi confirmado. Não abrir portas de tracker até confirmar fabricante, modelo, protocolo e TCP/UDP necessário; depois abrir apenas essa porta no firewall e publicar o listener correspondente no serviço Traccar.
- [ ] Restringir SSH a IPs administrativos ou VPN; não o expor globalmente.

## 4. Backups e restauro

### PostgreSQL do Traccar self-hosted

- O perfil `self-hosted-traccar` inicia um backup imediato e depois repete a cada 24 horas.
- O dump custom-format é escrito em `deploy/backups/` no disco do host/VPS, com permissões restritas, retenção de 14 dias e teste de restauro diário numa base temporária.
- Consultar o resultado em `docker compose --profile self-hosted-traccar logs traccar-backup`.
- A pasta bind-mounted não fica dentro do container. No VPS, fica no disco do directório do deployment; no Docker Desktop, fica no directório do projecto partilhado com o container.
- Esta cópia local não protege contra perda do VPS/disco. Antes de produção, decidir e configurar cópia off-site e encriptação do disco/backup; monitorizar espaço livre suficiente para dump e restauro temporário.

### Base Supabase da aplicação

- [ ] Confirmar que o plano Supabase oferece backups automáticos diários ou PITR e configurar retenção apropriada no projecto.
- [ ] Fazer um restauro de teste para um projecto/ambiente de staging separado; nunca testar sobrescrevendo produção.
- [ ] Registar a data e o resultado do último restauro de teste.
- A base Supabase é gerida pelo fornecedor e não é incluída no backup PostgreSQL do Traccar. A configuração/execução depende do plano Supabase e deve ser confirmada no seu painel.

## 5. TLS e arranque — apenas após aprovação

- [ ] Confirmar DNS, domínios, `.env`, `api.env`, firewall e backups antes de iniciar.
- [ ] O Caddy obtém e renova certificados automaticamente quando o domínio resolve para o VPS e as portas 80/443 estão acessíveis.
- [ ] Iniciar Traccar self-hosted e API/Caddy apenas com autorização explícita:

  ```sh
  docker compose --profile self-hosted-traccar up -d --build
  ```

- [ ] Para Traccar externo, iniciar sem o perfil:

  ```sh
  docker compose up -d --build
  ```

- [ ] Validar `/health`, login, CORS, relatórios e integração real sem expor tokens nos logs.
- `/health` confirma apenas que o processo HTTP da API responde; não confirma Supabase, Traccar ou entrega de webhooks.
- O GitHub Actions executa testes/builds e constrói a imagem, mas não faz deploy automático.

## Rollback

- Preservar `.env`, `api.env`, `deploy/backups/` e volumes nomeados antes de actualizar a imagem.
- Reverter para a imagem/revisão anterior e validar o healthcheck.
- Restaurar dados apenas num processo separado, com backup verificado e plano de recuperação aprovado.
