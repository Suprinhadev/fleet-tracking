# Frontend

## Stack

- Next.js 16.4.6
- React 19
- TypeScript
- Google Maps via `@vis.gl/react-google-maps`, with Leaflet/React-Leaflet fallback
- Lucide React
- Supabase JS
- CSS global em `web/app/globals.css`

## Estrutura

- `web/app/layout.tsx`: layout raiz e metadata.
- `web/app/page.tsx`: monta `Dashboard` na rota `/`.
- `web/app/dashboard/page.tsx`: alias directo da mesma visão geral em `/dashboard`.
- `web/app/reset-password/page.tsx`: conclusão pública do fluxo de recuperação de senha.
- `web/components/Dashboard.tsx`: aplicação principal.
- `web/components/TrackerMap.tsx`: mapa Google Maps, com fallback Leaflet.
- `web/lib/supabase.ts`: cliente Supabase browser.
- `web/lib/position-state.ts`: estado de posição e merge.
- `web/lib/engine-stop.ts`: regra de bloqueio de interface.
- `web/lib/geofences.ts`: WKT de geocercas.
- `web/lib/trips.ts`: normalização e resumo de viagens.
- `web/lib/units.ts`: conversão knots/km/h.

## Navegação

A aplicação usa `/` e `/dashboard` como entradas para o mesmo `Dashboard`; a navegação entre módulos usa o estado local `activeSection`:

- `overview`
- `map`
- `vehicles`
- `trips`
- `alerts`
- `users`
- `geofences`
- `audit`
- `settings` (apenas Programador)

Não existem rotas Next.js separadas para cada módulo.

Os mini-links usam parâmetros permitidos em `/?section=...`: `state` para o mapa/lista de veículos, `group` para mapa e alertas, `incomplete=true` para cadastro incompleto, `status`/`category` para alertas e `period=today` para viagens. A secção e cada filtro só são aplicados quando o utilizador tem a permissão correspondente; grupos também exigem `groups.view`. Filtros inválidos ou sem permissão são ignorados. Os dados continuam sujeitos ao escopo e à autorização da API. A navegação interna mantém a URL actualizada e o botão Voltar restaura a secção anterior; links abertos directamente passam pela mesma validação.

O destino de viagens mantém a seleção por veículo já existente; o indicador agregado de distância da Visão geral não altera esse escopo.

A ficha do veículo abre num drawer/modal a partir da lista ou do cartão rápido do mapa, sem navegar para uma página própria. Mantém os separadores de Resumo, Viagens, Alertas e Auditoria conforme as permissões efectivas e permite imprimir/guardar a ficha como PDF.

As definições da plataforma são apenas de leitura e exclusivas do Programador. Mostram nome, email, contacto, WhatsApp, papel e organização do perfil obtidos de `/api/access/me/profile`, actualizados após alterações no menu da conta. Os canais de notificação por email/WhatsApp são estados distintos do perfil: “Não configurado” indica ausência do webhook correspondente. Mostram também os estados da API, da sessão autenticada e das verificações reais de Traccar/base de dados; não mostram valores secretos ou URLs e não afirmam que os envios de email/WhatsApp foram entregues.

A pesquisa superior é apresentada apenas em Veículos, Viagens e Gestão de acessos. Filtra veículos e grupos por nome/matrícula, viagens e os respetivos totais/exportações pelo veículo, utilizadores por nome/email e organizações pelos seus dados de identificação/contacto. Quando não há correspondências, a secção mostra um estado vazio com o termo pesquisado. Fica oculta em Visão geral, Mapa, Alertas, Geocercas, Auditoria e Definições; Mapa e Auditoria mantêm as suas pesquisas próprias.

## Sessão

`browserSupabase()` cria um único cliente com URL/anon key públicas. O dashboard consulta `getSession()` e utiliza o access token em todas as chamadas à API.

O logout executa `supabase.auth.signOut()`.

O menu da conta permite editar nome, email, contacto e WhatsApp através de `/api/access/me/profile`, e alterar a password ou solicitar a revogação das outras sessões através das rotas self-service. Uma alteração de email apresenta aviso de confirmação, dependente da configuração do Supabase Auth. A revogação não apaga fisicamente refresh tokens; o comportamento real de sessões e confirmação deve ser validado no ambiente de produção. Erros de rede ou servidor em alterações podem corresponder a operações parcialmente aplicadas.

## Estado

Não há Redux/Zustand/Context global. `Dashboard.tsx` usa `useState`, `useEffect`, `useMemo` e `useRef`. A única sessão global relevante é a sessão do Supabase.

## Dados em tempo real

O dashboard:

- Atualiza `/api/devices` e `/api/positions` a cada 10 segundos.
- Apresenta a idade da última actualização com uma acção manual de actualização; o indicador não expõe detalhes técnicos da ligação.
- Mantém SSE `/api/live`, reconectando após falhas com espera progressiva entre 1 e 30 segundos. Respostas 401/403 interrompem as tentativas.
- Mescla atualizações parciais de dispositivos sem perder metadados existentes, como matrícula e limite de velocidade.
- Recarrega a página quando recebe `accessChanged`.
- Faz logout quando recebe `accessRevoked`.
- Emite notificação do navegador para eventos live com permissão concedida.
- Esconde navegação e acções sem permissão efectiva e mostra mensagem quando a organização não tem plano activo ou está suspensa.

## Secções

### Visão geral

Organiza a frota em centro de comando, operação, distribuição/viagens, alertas, atenção e gestão/auditoria. Os indicadores operacionais, alertas, viagens e veículos offline respeitam o âmbito de veículos acessíveis; Dono/Programador com `groups.view` podem limitar a visão geral a um grupo. Os estados usam o tempo da posição e a comunicação do dispositivo: sem posição ou comunicação recente (30 minutos), o veículo fica offline; velocidade zero sem movimento e com ignição desligada ou ausente indica parado. Uma posição de movimento com mais de 10 minutos não é apresentada como movimento fiável. A validação de segurança do comando de motor continua a exigir um `fixTime` recente. Os dados administrativos só são consultados para Dono/Programador com permissões efectivas.

A distância e as viagens do dia são agregadas usando os endpoints existentes de relatórios Traccar por dispositivo, em lotes pequenos e limitados aos veículos do âmbito actual. Se algum relatório falhar, a distância não é apresentada como um total parcial. Veículos sem posição aparecem como sem sinal; a duração offline é calculada a partir da última posição recebida e não é apresentada como duração de paragem. A página não apresenta módulos de combustível ou temperatura, nem inventa valores quando um relatório falha.

### Login

Usa o logo AiConnect como fundo fullscreen, com blur e overlay escuro; o formulário fica num card central translúcido com efeito glassmorphism. Campos e botão usam cantos arredondados e o vermelho da marca. O layout adapta-se a ecrãs móveis, tablets e desktops.

O login permite mostrar/ocultar a senha, evita submissões duplicadas e apresenta feedback de carregamento/erro. A recuperação envia o pedido por `browserSupabase().auth.resetPasswordForEmail`, sem expor o endpoint administrativo nem a chave service-role; o link regressa à origem actual em `/reset-password`, onde a nova senha é confirmada e actualizada. A senha exige pelo menos 12 caracteres. O endereço de redirecionamento deve estar permitido na configuração de Redirect URLs do Supabase Auth.

No dashboard, a sidebar usa fundo vinho/carvão, com o logótipo sobre uma placa branca, navegação agrupada por Operação, Frota e Administração e destaque na opção activa. Os grupos e opções continuam sujeitos às permissões existentes. A fonte Inter é distribuída com o frontend, com fontes de sistema como alternativa. O restante fundo mantém-se claro; a transparência/blur fica limitada à topbar, notificações e painéis da visão geral, sem alterar a legibilidade das tabelas e do mapa.

### Mapa

Mostra o estado do veículo seleccionado, marcador de curso/estado e geocercas no mapa. O cabeçalho identifica o mapa da frota e a lista assinala o veículo seleccionado, mesmo quando não há GPS disponível para o focar. A ficha rápida do marcador é compacta; avisos de posição antiga e de telemetria em falta ficam na expansão do veículo, sem duplicação no popup.

No fallback Leaflet, os mapas com seletor permitem alternar entre ruas e imagens Esri World Imagery. Com `NEXT_PUBLIC_CARTO_API_KEY` definida, usam CartoDB Voyager para ruas e rótulos CARTO/OpenStreetMap sobre o satélite; sem chave, usam OpenStreetMap para ruas e satélite sem rótulos CARTO. A chave é pública no browser e incluída no bundle durante o build: use uma chave adequada para exposição pública e configure as restrições disponíveis no fornecedor.

Quando `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` está configurada, os mapas da frota, viagens e edição de geocercas usam Google Maps em português (região MZ). Os mapas com seletor de camada permitem Ruas, Satélite e Híbrido. Na ausência da chave, falha de carregamento ou `gm_authFailure`, regressam ao Leaflet. A chave Google é pública no browser e fixada no build; deve ser restringida por domínio e às APIs necessárias, com faturação e quotas adequadas. A utilização comunica dados de navegação ao fornecedor.

Com rato, a roda aplica zoom directamente sobre os mapas da frota e das viagens.

As actualizações dos marcadores interpolam posição e rumo durante um segundo, sem ultrapassar o ponto recebido; uma nova posição cancela a animação anterior. A preferência de movimento reduzido desactiva a interpolação.

Quando não há posição válida, usa coordenadas estáticas Maputo como posição de fallback visual. Isto não representa uma localização confirmada do veículo.

### Veículos

Pesquisa superior, filtro por estado, ficha detalhada em modal, edição/criação/apagamento e envio de comandos. A pesquisa filtra a lista de veículos e grupos pelo nome, matrícula e dados identificativos disponíveis. A ficha reutiliza os dados de `/api/devices` e `/api/positions`, mostra a idade da posição GPS para não a apresentar como atual quando estiver desactualizada, apresenta “—” nos campos sem dados e condiciona IMEI, chassis e telefone do SIM às permissões sensíveis existentes. Não exige endpoints ou tabelas adicionais.

A confirmação de bloqueio ou retoma apresenta o veículo, a ignição e a velocidade da última posição e a idade dessa posição; essas leituras não garantem o estado actual do veículo.

### Viagens

Suporta hoje, últimos sete dias, mês civil actual e intervalo personalizado. Opções históricas e datas seleccionáveis seguem `playback.view` e o limite diário efectivo; para utilizadores com limite, o mês só é apresentado quando este cobre o período desde o primeiro dia do mês. Programador mantém o acesso histórico sem limite de plano, conforme a validação do backend. Obtém viagens, pontos da rota e paragens em chamadas separadas. A rota é ajustada ao mapa e pode ser reproduzida com Play/Pause, controlo de posição, velocidade e marcador temporal; a matrícula, ou o nome na sua ausência, acompanha o marcador e os controlos. Os pontos são ordenados por hora e os inválidos são descartados. Velocidade máxima zero no relatório Traccar é tratada como telemetria ausente, não como máximo real de zero.

O seletor de veículos e o período ficam acima dos indicadores; a lista ao lado do mapa tem scroll próprio. A pesquisa superior filtra as viagens por nome ou matrícula do veículo e recalcula indicadores, resumo por veículo e exportações para o mesmo subconjunto. O resumo por veículo abre num modal e identifica relatórios indisponíveis. O menu Exportar no cabeçalho reúne CSV e PDF para um ou vários veículos.

Utilizadores com `trips.export` podem descarregar um CSV UTF-8 com o resumo e as viagens do período seleccionado, incluindo veículo, matrícula e paragens da viagem aberta. `reports.export` permite imprimir o relatório ou guardá-lo como PDF através do diálogo do navegador. Com vários veículos, ambos incluem um resumo por veículo; falhas são identificadas como dados indisponíveis e os totais como parciais. Na impressão do relatório, margens específicas evitam os cabeçalhos e rodapés automáticos no Chromium; se o navegador ou as suas definições os acrescentarem, desactive «Cabeçalhos e rodapés» no diálogo. Os ficheiros não incluem IMEI, chassis ou telefone do SIM; não foi criada uma API de exportação nem uma tabela adicional.

### Alertas

Lista os até 200 alertas mais recentes, com filtros de estado e categoria. Os tipos conhecidos são apresentados em português; tipos desconhecidos mantêm o nome recebido. O indicador “Velocidade / geocerca abertas” conta eventos abertos dessas duas categorias, não uma severidade atribuída pela API. Reconhecer e resolver exigem `alerts.acknowledge` e papel `developer`, `owner` ou `manager`.

Em “Limite de velocidade” são apresentados os veículos acessíveis com o limite individual configurado ou “Sem limite configurado”; a ausência desse limite não exclui outros limites do Traccar. A lista exige `vehicles.view`, e a edição exige `developer` ou `owner` com `vehicles.edit`. Um valor inteiro de 1 a 300 km/h configura o limite; um campo vazio remove-o. A alteração é enviada à API e refletida localmente após confirmação da resposta.

Eventos recebidos pelo live atualizam alertas e notificações sem pedidos simultâneos para a mesma lista. Como o evento pode chegar antes da gravação, são feitas até cinco consultas para confirmar o respetivo ID; se não for confirmado, é mostrado um aviso e a sincronização imediata não é garantida. As listas mantêm os limites dos endpoints.

O sino consulta notificações com `alerts.view` e distingue carregamento, erro com nova tentativa e lista vazia. App reflete o estado devolvido pela API e Navegador a permissão local; Email e WhatsApp indicam apenas a configuração dos webhooks globais da API, não dados do perfil nem confirmação de entrega. Se a consulta dos canais falhar, estes são apresentados como indisponíveis.

### Utilizadores

As mini-abas separam utilizadores e organizações. A lista de utilizadores, atribuições e criação/edição só ficam disponíveis conforme as permissões efectivas. Os indicadores mostram utilizadores ativos, os três presets reais de permissão e veículos atribuídos; o papel de owner é apresentado como Admin sem alterar o valor interno. A edição abre um único modal com as abas Utilizador (perfil, estado, segurança e veículos atribuídos) e Permissões (preset, permissões individuais/sensíveis e limite de playback). Admin só recebe utilizadores da sua organização; o backend continua a validar o acesso.

Programador e Admin com `users.manage` podem abrir a ficha através de `GET /api/access/users/:userId/overview`. A ficha mostra identidade, estado, veículos atribuídos e até 20 ações recentes; o servidor aplica os respetivos âmbitos. Quando `vehiclesRestricted` é verdadeiro, apresenta um aviso de permissão. Uma lista de auditoria vazia não distingue ausência de ações de falta de `audit.view`. Erros permitem nova tentativa e o fecho devolve o foco à ação que abriu a ficha.

As abas Ativos, Desativados e Removidos usam o estado efectivo da API e mostram contagens, prazo de desactivação, data/motivo da eliminação e `deletionRequestPending` quando presente. A lista e as operações respeitam o âmbito devolvido pelo servidor; a própria conta não apresenta acções de ciclo de vida. Papéis com `users.manage` podem desactivar por prazo determinado ou indeterminado e reactivar. O prazo é introduzido na hora local e enviado como ISO com fuso UTC.

Programador elimina e restaura directamente com motivo obrigatório; outros papéis autorizados solicitam eliminação e não podem repetir enquanto o pedido estiver pendente. A edição de perfil já não altera o estado da conta: as operações próprias preservam o prazo e o fluxo de auditoria. O sino do Programador consulta pedidos pendentes a cada 15 segundos e permite confirmar ou rejeitar, somando-os ao contador de notificações. Os nomes são obtidos da lista de utilizadores; quando indisponíveis, é mostrado o identificador devolvido pela API. Os dados e o sino são actualizados após as operações; falhas parciais ou de rede são apresentadas sem afirmar sucesso.

Estes fluxos dependem da API de ciclo de vida e do schema de pedidos correspondente, ainda não validados em ambiente real nesta alteração. A aplicação da migration e a publicação da API dependem de autorização separada.

Programador escolhe um plano ao criar uma organização e pode alterá-lo depois. Dono cria organizações-filhas sem escolher o plano; a filha herda automaticamente o plano da mãe.

### Geocercas

Permite desenhar círculos/polígonos no mapa e atribuir vários veículos através de uma lista expansível com caixas de selecção e aplicação explícita. Círculos usam WKT `CIRCLE (lat,long,raio)`. Polígonos usam `POLYGON ((lat lon,...))`.

### Auditoria

Só aparece na navegação para `developer`/`owner`; identifica o responsável, traduz ações conhecidas, permite pesquisar, filtrar por entidade/data e paginar no servidor. Os detalhes são apresentados em texto legível; o JSON técnico só é expandido pelo Developer. Owner recebe apenas registos da sua árvore e as próprias entradas históricas sem organização associada.

## Loading, erros e feedback

Cada secção mantém estados próprios de loading. Erros são exibidos em banners/placeholders ou feedback toast. Os toasts partilham estrutura e comportamento no canto inferior direito, fecham com X, após cinco segundos ou quando o utilizador interage com outra opção. Sucesso usa verde, erro usa vermelho de estado distinto da marca e informação usa tons neutros, com texto contrastante. A função `apiFailureMessage` tenta extrair `{error}` ou texto da resposta.

## Formulários

Os formulários usam `FormData` e validação nativa/servidor. Os campos obrigatórios de veículos, utilizadores, geocercas e regras de velocidade têm asterisco e legenda, com mensagens de validação em português. O limite de velocidade individual pode ficar vazio para remover o limite. Zod no backend é a validação autoritativa.

## Design

CSS global com layout responsivo desktop/mobile, sidebar, topbar, cards e overlays. Não há design system externo. A UI está em português. Controlos interactivos recebem um indicador de foco por teclado consistente e animações respeitam `prefers-reduced-motion`.

Os estados operacionais usam tokens centralizados em `web/app/globals.css`: movimento verde, parado cinzento-azulado, ocioso âmbar e estado não fiável vermelho. Cartões, badges, filtros, mini-links e mapa incluem indicação textual e/ou ícone conforme o espaço; gráfico e banner usam pontos ou barras de estado junto do texto. O marcador sem estado fiável usa contorno e forma próprios.

No mobile, a navegação lateral fechada fica fora do percurso de tabulação. Ao abrir, o foco vai para o botão de fechar; Escape fecha o menu e devolve o foco ao botão que o abriu.

`DashboardUI.tsx` reúne os componentes reutilizáveis de cabeçalho, KPI, estado vazio, tabela com scroll horizontal, drawer e confirmação. O cabeçalho, pesquisa, notificações e utilizador são comuns às secções. Em ecrãs móveis, os cartões ficam numa coluna, as tabelas mantêm scroll próprio e o menu lateral também pode ser aberto/fechado por gesto horizontal.

IMEI e identificadores internos do Traccar são apresentados apenas ao Programador. Os estados vazios incluem ícone, orientação e uma acção adequada quando disponível; erros de carregamento não são apresentados como listas vazias.
