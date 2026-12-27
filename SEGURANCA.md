# Revisão de segurança do Brisa

## Verificação do Brisa 1.0.14

Em 6 de dezembro de 2026, a compilação Windows x64 passou em 28 testes automatizados. Os dois testes do atualizador que dependem do GitHub público ficaram fora dessa execução. O Clippy passou com todos os alvos e recursos habilitados e com avisos tratados como erros.

| Área | Resultado observado |
| --- | --- |
| Navegação e player | Os testes verificaram limites de origem, permissões, endereços de rede local, redirecionamentos da ponte HLS e diagnóstico HTTPS por `HEAD`. |
| Salas e perfis | Oito verificações passaram em SQLite local com duas contas de teste. A bateria cobriu origem da requisição, sessão, isolamento do perfil, convite, chat, logout e cabeçalhos de segurança. |
| Dependências | O OSV retornou zero alertas para 77 versões Rust de registro e quatro versões npm, incluindo as bibliotecas de reprodução distribuídas. |

A revisão levou a ajustes na classificação de endereços e nomes locais e na distinção entre o bloqueio do Brisa e a resposta da origem de mídia. As mudanças do macOS foram revisadas estaticamente. A bateria local não mediu login Google ou Firebase em produção, áudio WebRTC ou a expiração de sessões pelo tempo. [OSV](https://osv.dev/)

## Verificação do Brisa 1.0.10

Em 3 de dezembro de 2026, 23 testes automatizados passaram na compilação Windows x64. Dois testes adicionais que dependem do GitHub público ficam fora da execução padrão. A auditoria das 79 entradas de dependências em `Cargo.lock` no RustSec, revisão `181bf75`, não encontrou avisos.

- **Tradução local.** O WebView2 traduziu texto em espanhol dentro de uma página em português, preservou os menus e o rascunho e restaurou os originais. A tradução de seleção preservou o início, o fim e os demais trechos da página. O código de transformação roda em um contexto isolado do JavaScript do site.
- **Markdown.** A prévia de um arquivo local exibiu a tabela, tratou HTML embutido como texto, apresentou a descrição no lugar da imagem remota e rejeitou o destino de um link `file:`.
- **Seletor de cor.** O teste no Windows comparou o resultado HEX e RGB da lupa com uma amostra de cor conhecida. A ferramenta limita a leitura de pixels à área da página em primeiro plano.

## Verificação do Brisa 1.0.9

Em 3 de dezembro de 2026, 20 testes automatizados passaram na compilação Windows x64. A suíte também abriu páginas locais no WebView2 para verificar os fluxos de navegação, pop-ups, cookies e configurações.

| Cenário | Resultado observado |
| --- | --- |
| Bloqueio de conteúdo | O Brisa bloqueou os pedidos de uma imagem de anúncio, um script rastreador e uma janela automática. O servidor local registrou zero requisições para os três recursos. O Chrome com perfil novo foi usado como controle e buscou a imagem e o script. |
| Cookies e pop-ups permitidos | O fluxo de login compartilhou a sessão entre abas e devolveu o controle à página de origem. A sessão persistiu após reiniciar e limpar o cache. O logout encerrou a sessão. |
| Controle por origem | Os testes validaram permissões de sites, separação das exceções por origem e perfil privado, HTTPS por padrão e bloqueio de destinos locais declarados em URLs de páginas públicas. |
| Atualizador | A suíte verificou a seleção de versões estáveis e a rejeição de metadados ou bytes incompatíveis com o SHA-256 esperado. Dois testes adicionais consultaram a release 1.0.8 e validaram o tamanho, o SHA-256 e a marca de origem da Internet do instalador baixado. |
| Dependências | O cargo-audit consultou o RustSec na revisão `181bf75` e retornou zero vulnerabilidades. Uma consulta ao OSV retornou zero alertas para 69 versões de crates e uma versão npm fixadas nos arquivos de lock. |

O relatório cobre o código do Brisa, as dependências listadas e os cenários executados. O WebView2 e o Windows têm ciclos próprios de atualização. O instalador da versão 1.0.9 é distribuído sem assinatura Authenticode. O SHA-256 da versão está nos anexos oficiais. [Resultados do benchmark e da filtragem](benchmark-1.0.9.json) · [RustSec](https://rustsec.org/) · [OSV](https://osv.dev/) · [Release 1.0.9](https://github.com/mayconBertucci/brisa-browser/releases/tag/v1.0.9)

## Correções

| Área | Comportamento revisado |
| --- | --- |
| Navegação local | O Brisa verifica o destino de navegações, pop-ups e requisições interceptadas. Para páginas públicas, isso bloqueia loopback, intervalos IPv4 privados e link-local, IPv6 local e IPv4 local representado como IPv6. A navegação pela barra continua disponível para um endereço local explícito de acordo com a regra de HTTPS. [RFC 6761](https://www.rfc-editor.org/rfc/rfc6761.html#section-6.3) |
| Perfil local | A gravação confere o mesmo limite de tamanho usado na leitura. A substituição do perfil só ocorre depois que o arquivo temporário válido foi gravado. |
| Arrastar favoritos | O gerenciador aceita arrastes iniciados com o ponteiro na própria página interna. O código Rust confirma a existência dos itens e impede que uma pasta seja movida para dentro de si mesma ou de suas subpastas. |
| Privacidade | Fechar a última aba privada libera o último controlador InPrivate e remove as exceções privadas da sessão. Quando ela é a única aba da janela, o Brisa volta à página inicial interna. |
| Regras adicionais | A opção `--rules` lê até 8 MiB de texto UTF-8 e informa o erro ao abrir um arquivo maior. |
| Cache de rede | O comando de limpeza é fixo e só pode ser solicitado pela página interna de configurações. A ação usa a limpeza de cache do motor e preserva os cookies. [Protocolo de cache do Chromium](https://chromedevtools.github.io/devtools-protocol/tot/Network/#method-clearBrowserCache) |

## Limites e dependências

O filtro de transporte, o bloqueio de pop-ups e a verificação de origem na ponte de páginas internas foram revisados no código Rust. A proteção de rede local examina os endereços escritos na URL e os nomes especiais sob `.localhost`. A resolução DNS e a cobertura dos eventos dependem do motor. O controle de navegação do WebView2 pode começar uma requisição GET durante a decisão do aplicativo. [Segurança em WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/security) · [Evento de início de navegação](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2navigationstartingeventargs)

A revisão do Brisa 0.10.1 consultou o RustSec local por meio do `cargo-audit` e o OSV em 26 de novembro de 2026. A consulta ao OSV retornou zero avisos para 69 versões de crates e uma dependência npm fixadas nos arquivos de lock. A verificação do motor Chromium e das proteções do Windows tem escopo próprio. [RustSec](https://rustsec.org/) · [OSV](https://osv.dev/)

## Atualizações no Brisa 1.0.6

O atualizador consulta o repositório oficial, aceita versões estáveis mais recentes e exige o SHA-256 do instalador versionado. O download usa HTTPS com validação de certificados, limita o corpo da resposta e só segue redirecionamentos para os domínios de distribuição do GitHub permitidos no código. [Metadados de anexos do GitHub](https://docs.github.com/en/rest/releases/assets)

O Brisa confere o SHA-256 dos dados recebidos e do arquivo gravado. Ele mantém o arquivo aberto em modo somente leitura, sem compartilhamento para escrita ou exclusão, até entregá-lo ao Windows. O arquivo preserva a marca de origem da internet. A versão 1.0.6 é distribuída sem assinatura Authenticode. [Reputação no SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)

Em 27 de novembro de 2026, o `cargo-audit` consultou o banco RustSec atualizado e a consulta ao OSV retornou zero avisos para as 70 versões Rust e npm consultadas. O teste de rede baixou o instalador oficial e conferiu o tamanho, o SHA-256 e a marca da internet sem executá-lo. [RustSec](https://rustsec.org/) · [OSV](https://osv.dev/)

## Extensões

A ativação e o gerenciamento de extensões ficam indisponíveis pela biblioteca `windows-webview 0.100.0` usada pelo Brisa. A API do motor aceita extensões locais descompactadas por perfil quando habilitada no ambiente. Uma implementação precisa de controles de instalação, habilitação e remoção, isolamento das páginas internas e pontos de entrada para as interfaces das extensões. A API de instalação por pasta oferece uma base para esse trabalho. [Extensões por perfil no WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2profile7) · [Opção do ambiente](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2environmentoptions6)
