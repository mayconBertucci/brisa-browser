# Arquitetura do Brisa

Este documento descreve o código da versão 1.0.11. O navegador roda no computador, as salas usam um serviço HTTPS e o site de downloads é estático.

```mermaid
flowchart LR
    win["Windows · Rust, Win32 e WebView2"]
    mac["macOS · Swift, AppKit e WebKit"]
    play["Brisa Play · HTML, CSS e JavaScript"]
    media["Emissores de vídeo e listas M3U"]
    authWeb["Janela de login · autorização da conta"]
    party["Render Free · API de salas em Node.js"]
    firebase["Firebase Spark · Authentication"]
    google["Google Identity Services"]
    second["Outro participante"]
    pages["GitHub Pages · site de downloads"]
    releases["GitHub Releases · EXE, DMG e SHA-256"]

    win --> play
    mac --> play
    play -->|"Mídia e listas por HTTPS"| media
    play -->|"Abre a autorização"| authWeb
    authWeb -->|"Login e aprovação do código"| party
    authWeb -->|"Conta Google"| google
    party -->|"Verifica identidade"| firebase
    play <-->|"Estado, chat e sinalização"| party
    second <-->|"Estado, chat e sinalização"| party
    play <-->|"Voz WebRTC"| second
    pages --> releases
```

## Navegador no computador

| Componente | Onde está | Responsabilidade |
| --- | --- | --- |
| Windows | [src/main.rs](src/main.rs), [src/browser.rs](src/browser.rs) e [vendor/windows-webview](vendor/windows-webview) | Janela e abas em Win32. O WebView2 renderiza páginas e administra os dados web do perfil. O navegador trata a navegação, os downloads e a integração com as páginas internas. |
| macOS | [macos/main.swift](macos/main.swift) e [macos/Browser.swift](macos/Browser.swift) | Janela e menus em AppKit, abas em WKWebView e armazenamento temporário nas janelas privadas. O empacotamento usa os mesmos arquivos do Brisa Play que a versão Windows. |
| Proteção | [src/protection.rs](src/protection.rs), [src/site_permissions.rs](src/site_permissions.rs) e [macos/filter-rules.rs](macos/filter-rules.rs) | EasyList e EasyPrivacy alimentam o filtro Rust no Windows e a lista de regras de conteúdo no WebKit. O Windows também verifica navegação, pop-ups, HTTPS e destinos de rede local. Veja a [revisão de segurança](SEGURANCA.md) e o [inventário de paridade](PARIDADE.md) para a cobertura de cada versão. |
| Perfil Windows | [src/profile.rs](src/profile.rs) e [src/instance.rs](src/instance.rs) | Preferências, favoritos e histórico ficam no perfil local. O bloqueio do perfil coordena a abertura concorrente. Cookies e outros dados web ficam no armazenamento do WebView2. |
| Tradução | [src/translate-document.js](src/translate-document.js), [src/translation.rs](src/translation.rs) e [macos/Translation.swift](macos/Translation.swift) | A página fornece trechos de texto ao tradutor local em Node.js com Bergamot. O host devolve o texto traduzido para a mesma aba e o indicador informa o andamento. Os modelos são baixados sob demanda e verificados pelo hash. |

O Windows serve os arquivos empacotados do player em `https://brisa.invalid`. O macOS usa o esquema interno `brisa-local://player`. O controle de tela cheia pode acionar a janela nativa, mantendo os controles e a sala junto do vídeo.

No Windows, [inspector.rs](src/inspector.rs) gerencia o encaixe do DevTools do WebView2 para as abas de navegação. O Brisa posiciona o painel e mantém a mesma sessão de inspeção ao mover as ferramentas para uma janela separada ou de volta para a aba.

## Brisa Play

[player.html](src/player.html), [player.css](src/player.css) e [player.js](src/player.js) implementam o catálogo, a biblioteca e os controles de vídeo. [player.rs](src/player.rs) expõe os arquivos internos no Windows e [Browser.swift](macos/Browser.swift) os serve no macOS.

O player aceita listas M3U, PLS e XSPF e manifestos HTTPS do protocolo Stremio usado também pelo Nuvio. Ele lê catálogos, consulta os complementos de fontes instalados e usa o Cinemeta para títulos identificados pelo IMDb quando o catálogo ou os metadados precisam de complemento. O manifesto é tratado como dados. O player consulta a origem diretamente, sem cookies nem execução de código do complemento.

O transporte do player desktop lê MPEG-TS ao vivo e recursos HLS por HTTP quando o destino é um IPv4 público. Recursos HLS HTTP ficam restritos ao IP e à porta da playlist inicial. WinHTTP e o curl do sistema usam filas limitadas e recusam redirecionamentos. O hls.js e o mpegts.js entregam os dados ao WebView. O MPEG-DASH por HTTPS usa dash.js, carregado sob demanda.

- [player-catalog.json](src/player-catalog.json) descreve canais oficiais, obras com licença aberta e atalhos dos serviços com conta, DRM ou regras regionais. Os títulos reproduzíveis usam a fonte original.
- O player carrega mídia diretamente do emissor ou abre arquivos escolhidos no computador. HLS usa o suporte nativo quando disponível ou a cópia empacotada de [hls.js](vendor/hls.js). A fonte determina as resoluções, faixas de áudio e legendas disponíveis.
- A importação busca listas M3U por HTTPS sem enviar credenciais do player. A biblioteca filtra as entradas elegíveis, limita a importação a 16 MiB por lista e suporta até 20.000 fontes. O perfil guarda os endereços das listas, o catálogo selecionado e o histórico de reprodução. Arquivos M3U importados ficam em IndexedDB. A biblioteca restaura a última lista escolhida ao reabrir e migra listas remotas salvas pela versão anterior. A retomada vale para conteúdo sob demanda.
- O catálogo e as listas montam os cartões em lotes à medida que a pessoa rola a grade. As faixas horizontais do catálogo aparecem na visualização **Por temas**, usando a categoria de cada título.

## Salas e login

1. [src/party.js](src/party.js) verifica a sessão do perfil ao abrir o painel do vídeo. Quando é preciso entrar, o player inicia o pareamento com o serviço oficial e passa o código ao host. O host abre o endereço HTTPS fixo em uma janela de login de um navegador instalado. O serviço encaminha o pareamento para [a página exclusiva de login](party/login.html) antes de renderizar o catálogo. O macOS também pode usar a janela de autenticação do sistema. A autorização expira em cinco minutos e o player resgata o acesso com uma prova de uso único.
2. [party/firebase.mjs](party/firebase.mjs) usa o Firebase Authentication para cadastro por e-mail, confirmação e recuperação de senha. No login Google, o token do Google inclui o SHA-256 do desafio de uso único. O serviço verifica o destinatário e o desafio e envia o token com o valor original ao Firebase para verificação. O serviço de salas só emite uma sessão para uma conta com e-mail verificado.
3. [party/server.mjs](party/server.mjs) mantém a sessão web em cookie restrito e o acesso do aplicativo em token temporário. O armazenamento da origem interna do player guarda os tokens no perfil. Quando o acesso expira ou o Render reinicia, o serviço verifica o token de renovação com o Firebase e emite um novo acesso. **Sair da conta** apaga esses dados do perfil e encerra o acesso ativo à API. A API separa as origens web e desktop, limita as requisições e verifica a participação antes de aceitar ações da sala.
4. A criação e a entrada na sala acontecem no painel do player. Ao criar com uma fonte compartilhável, o servidor inicializa a sala com o vídeo, a posição e o estado de reprodução enviados pelo player. Cada sala aceita até seis pessoas e mantém até 60 mensagens em memória. Os players sincronizam os controles e baixam o vídeo diretamente do emissor.
5. A API encaminha a sinalização de voz. O áudio segue por WebRTC entre os participantes que ativarem a escuta. O microfone depende da ação explícita de cada pessoa. O player desktop reaproveita o consentimento anterior e encerra a captura quando a pessoa desliga o microfone ou sai do áudio. O STUN auxilia a conexão direta. Algumas redes exigem um relay TURN para a voz funcionar.

As contas ficam no Firebase Spark. O [manifesto do Render](render.yaml) define o serviço Free e carrega os identificadores públicos do Firebase e do Google pelo painel. O aplicativo usa [brisa-play.onrender.com](https://brisa-play.onrender.com/brisa-play/). A suspensão ou reinicialização da instância encerra as salas em memória. Dados locais de reprodução ficam no dispositivo. O modo de desenvolvimento usa SQLite para testar contas e salas em loopback. Veja as [instruções de configuração e teste](party/README.md).

## Compilação e distribuição

| Etapa | Onde está | Resultado |
| --- | --- | --- |
| Windows | [build.ps1](build.ps1), [package.ps1](package.ps1) e [workflow Windows](.github/workflows/windows-installer.yml) | Compilação Rust e instalador x64 em Inno Setup. |
| macOS | [macos/package.sh](macos/package.sh) e [workflow macOS](.github/workflows/macos-installer.yml) | Aplicativo universal para Intel e Apple Silicon, verificação de abertura e imagem DMG. |
| Releases | [GitHub Releases](https://github.com/mayconBertucci/brisa-browser/releases) | Instaladores versionados, nomes fixos `Brisa-Windows-x64.exe` e `Brisa-macOS.dmg` e arquivo `SHA256SUMS.txt`. |
| Site | [docs/index.html](docs/index.html), [docs/en.html](docs/en.html) e [docs/es.html](docs/es.html) | GitHub Pages apresenta a escolha de sistema e aponta para os anexos da release. |

O serviço de salas tem deploy separado do site e dos instaladores. O teste de uma publicação inclui abrir `/health`, autenticar por e-mail e Google, parear o player e usar duas contas para conferir convite, reprodução, chat e voz. Os instaladores devem corresponder à tag publicada, com o SHA-256 dos arquivos conferido antes de atualizar os links públicos.
