# Brisa 1.0.20

[Catálogo e favoritos](BRISA-PLAY-CINEMA.md) · [Verificação de complementos](BRISA-PLAY-STATUS.md) · [Brisa Play TV experimental no Windows](BRISA-PLAY-TV.md)

O Brisa é um navegador gratuito para Windows e macOS. A versão Windows usa Rust e Microsoft Edge WebView2. A versão Mac usa Swift, AppKit e WebKit.

[Arquitetura do navegador, do Brisa Play e do deploy](ARQUITETURA.md)

## Baixar e instalar

1. Baixe o [instalador mais recente do Brisa para Windows](https://github.com/mayconBertucci/brisa-browser/releases/latest/download/Brisa-Windows-x64.exe).
2. Feche as versões anteriores do Brisa e abra o instalador. Escolha português, espanhol ou inglês e selecione o tipo de instalação.
3. Abra **Brisa** pelo menu Iniciar. O Google abre por padrão. Se você abrir o Brisa novamente com o mesmo perfil, a versão atual traz a janela existente à frente ou chama sua atenção na barra de tarefas.

Funciona em Windows 10 e 11 x64. **Somente para mim** instala em `%LOCALAPPDATA%\Programs\Brisa` sem pedir administrador. **Para todos os usuários** instala em `%ProgramFiles%\Brisa` e pede autorização do Windows. Em ambos os casos, o Brisa roda com as permissões da conta e usa o perfil de cada usuário em `%LOCALAPPDATA%\BrisaBrowser\WebView2`.

Quando o WebView2 Evergreen está ausente, o instalador baixa o runtime da Microsoft. O desinstalador está em **Configurações do Windows › Aplicativos**. Para trocar de instalação por usuário para instalação para todos, desinstale a cópia por usuário primeiro para ter um único atalho no menu Iniciar.

Se aparecer **Este perfil do Brisa já está aberto**, localize as janelas de versões anteriores pelo menu da barra de tarefas e feche-as antes de abrir a versão nova. O arquivo de bloqueio protege os favoritos, as configurações e os dados da sessão contra atualizações de duas versões ao mesmo tempo.

O instalador da versão 1.0.20 é distribuído sem assinatura Authenticode. O SmartScreen pode sinalizar um aplicativo cuja reputação ainda é desconhecida. Compare o resultado do comando abaixo com a soma SHA-256 publicada na release. [Soma SHA-256 da versão mais recente](https://github.com/mayconBertucci/brisa-browser/releases/latest/download/SHA256SUMS.txt) · [Reputação no SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation)

```powershell
Get-FileHash -LiteralPath .\Brisa-Windows-x64.exe -Algorithm SHA256
```

### Instalar no Mac

Baixe a [imagem de disco para Mac](https://github.com/mayconBertucci/brisa-browser/releases/latest/download/Brisa-macOS.dmg), abra o arquivo e arraste **Brisa** para **Aplicativos**. A imagem contém o aplicativo universal para Apple Silicon e Intel e requer macOS 13 ou posterior. A distribuição usa assinatura ad hoc e o Gatekeeper pode pedir a confirmação em **Ajustes do Sistema › Privacidade e Segurança**. [Abrir um app de desenvolvedor não identificado](https://support.apple.com/pt-br/guide/mac-help/mh40616/mac)

## O que você ganha

- **Menos interrupções.** O motor de filtragem usa EasyList e EasyPrivacy para bloquear anúncios de rede e rastreadores. Também barra pop-ups automáticos e destinos reconhecidos como anúncios.
- **Controle dos bloqueios.** Clique no escudo ou no contador da barra de favoritos para ver o endereço e o tipo de cada bloqueio. Você pode pausar o filtro para o site atual durante a sessão.
- **Proteção em conexões.** HTTPS é exigido por padrão fora de loopback. O Brisa também verifica endereços IP privados, locais e link-local em requisições de páginas públicas. O WebView2 cuida dos certificados.
- **Sessões funcionais.** O filtro atua sobre requisições que correspondem às regras. Cookies de requisições permitidas continuam disponíveis. O teste local confirmou login em outra aba, sessão após reiniciar e preservação da sessão ao limpar apenas o cache.
- **Uma interface enxuta.** Abas fixadas, favoritos, histórico, bloqueios e configurações fazem parte do próprio navegador. A estante guarda o endereço e libera a aba até você voltar.

### RAM e espaço no disco

| Navegador | RAM privada mediana | Perfil no disco |
| --- | ---: | ---: |
| **Brisa 1.0.0** | **76,31 MiB** | **5,32 MiB** |
| Brave | 127,43 MiB | 72,51 MiB |
| Chrome | 209,09 MiB | 18,06 MiB |

Medição no mesmo Windows, com uma página local de 120 artigos, um perfil novo por execução e três execuções por navegador. A RAM inclui a árvore de processos, incluindo o WebView2 no Brisa. O espaço em disco mede o conteúdo do perfil de teste. Mais abas, vídeos e aplicações web podem mudar o resultado. [Como reproduzir](#desenvolver-e-verificar)

## Primeiros passos

| Recurso | Como usar |
| --- | --- |
| Barra de endereços | **Ctrl+L** foca o campo. Um duplo clique ou **Ctrl+A** seleciona o endereço inteiro. Setas e **Enter** escolhem uma sugestão. Os marcadores e o histórico fornecem sugestões locais. Com o Google selecionado, o Brisa também pode enviar termos parciais para obter sugestões em abas normais. Desative essa opção em **Configurações › Navegação**. |
| Abas e página inicial | **Ctrl+T** abre o Google com o campo de endereço pronto para digitar. Um ícone animado aparece quando a página demora a carregar. Arraste uma aba para mudar sua posição. Clique com o botão direito para duplicar, fixar, desafixar ou fechar. As abas normais fixadas voltam depois de reiniciar. |
| Favoritos | Clique na estrela ou use **Ctrl+D**. Arraste para uma borda de outro item para reordenar e solte no centro de uma pasta para mover para dentro. **Ctrl+Shift+O** abre o gerenciador. Use o caminho acima da lista para mover de volta a uma pasta superior. |
| Histórico | Use **Ctrl+H** para pesquisar visitas e excluir itens selecionados ou um dia de cada vez. |
| Aparência | Em **⋯ › Configurações**, escolha tema claro ou escuro e a cor Jade, Azul ou Violeta. |
| Zoom | Use **Ctrl + roda do mouse**. O percentual aparece ao lado do endereço. **Ctrl+0** restaura 100%. |
| Privacidade | **Ctrl+Shift+N** abre uma aba privada. Em **Dados de sites**, **Esvaziar cache** preserva os cookies. |
| Permissões de sites | Abra **Escudo › Permissões do site** para revisar notificações, localização, câmera, microfone e outras autorizações. Escolha **Perguntar** para apagar a decisão anterior e deixar o site solicitar a permissão novamente. |
| Tradução | Clique com o botão direito na página e escolha **Traduzir para [idioma]** ou **Mostrar texto original**. Defina o destino em **Configurações › Idiomas › Traduzir para**. A ação também está em **⋯ › Ferramentas**. |
| Seleção de cor | Em **Ferramentas**, ao lado da barra de endereço, escolha **Selecionar cor da página**. Use a lupa para escolher um pixel e copie o valor em HEX ou RGB. |
| Markdown | Em **Ferramentas**, abra **Visualizador de Markdown**. Cole texto ou abra um arquivo para ver a prévia formatada. |
| Brisa Play | Em **Ferramentas**, abra **Brisa Play**. Cole um link de mídia ou de um complemento, importe uma lista ou abra um arquivo local. Escolha **Ao vivo** ou **Sob demanda**. |
| DevTools | Pressione **F12** em uma aba de site para abrir o inspetor encaixado. Use o ícone de celular no painel para ativar a visualização responsiva. Você pode escolher um tamanho de celular ou tablet, informar as dimensões e girar a tela. O Brisa restaura a visualização original ao fechar o inspetor. |
| Downloads | Use o botão **Downloads** ou **Ctrl+J** para ver os downloads recentes desta sessão e abrir arquivos concluídos. Clique fora do painel para fechá-lo. Escolha **Alterar pasta…** no painel ou **Configurações › Downloads** para definir onde salvar os próximos arquivos. |
| Atualizações | No perfil padrão, o Brisa consulta novas versões ao abrir, quando o atalho reativa a janela e a cada seis horas. No menu **⋯ › Atualização disponível**, confirme em **Atualizar**. O Brisa baixa o instalador oficial, verifica seu SHA-256 e pede ao Windows para iniciá-lo. O instalador atualiza a instalação existente e reabre o navegador. O Windows pode pedir sua confirmação. |
| Estante | Use **Guardar aba na estante**. O Brisa libera a aba e carrega a página novamente quando você a reabre. |

### Tradução local

Para usar o tradutor, instale o [Node.js](https://nodejs.org/pt-br/download) no diretório padrão do Windows, `C:\Program Files\nodejs`. Na primeira tradução, o Brisa baixa o modelo Bergamot e verifica seu hash. O texto da página é processado no computador. Os idiomas disponíveis incluem português, inglês, espanhol, francês, italiano e alemão. O texto visível do documento principal é traduzido na própria aba, inclusive quando a página carrega mais conteúdo. Um indicador mostra o andamento e confirma quando a tradução termina. [Bergamot](https://github.com/browsermt/bergamot-translator)

Em uma página com vários idiomas, o Brisa identifica o idioma dos trechos de texto. Selecione um trecho e use **Traduzir seleção para [idioma]** para atualizar aquele texto no mesmo lugar.

A interface usa português do Brasil. O modelo local de português pode apresentar construções de outras variantes.

O visualizador de Markdown processa arquivos localmente. A prévia inclui tabelas, listas, código e citações. O HTML embutido aparece como texto e as imagens aparecem pela descrição. Links públicos são abertos por clique em outra aba.

### Brisa Play

Em **Ferramentas › Brisa Play › Catálogo Brisa**, explore vídeos e sinais públicos do Brasil e da Espanha. Combine a busca com filtros de tipo, tema, gênero, ano, década e região. Ordene por título ou lançamento. **Minhas listas** reúne os links importados e mostra os filtros disponíveis para os dados da fonte. Em complementos paginados, a contagem se refere aos itens já carregados. **Sites oficiais** reúne os atalhos dos serviços com conta, DRM ou regras regionais.

Importe arquivos M3U, PLS ou XSPF ou cole o endereço HTTPS da lista. Uma lista pode ter até 16 MiB. A biblioteca suporta 20.000 fontes e carrega mais itens ao rolar para baixo. No catálogo, **Por temas** reúne os vídeos em faixas por categoria. O player aceita HLS, MPEG-DASH, MPEG-TS, FLV e formatos de mídia cujo codec o aparelho consegue decodificar. O player de desktop também lê HLS e MPEG-TS ao vivo por HTTP quando a fonte usa IPv4 público. No caso de HLS por HTTP, a playlist, as chaves e os segmentos HTTP precisam usar o mesmo endereço e porta. Outros links HTTP dependem de a origem oferecer HTTPS.

Use **Minhas listas** para importar e gerenciar suas próprias listas e complementos. O Brisa Play não instala listas nem complementos de terceiros por padrão e não hospeda nem distribui a mídia importada. A disponibilidade depende do fornecedor. Quem importa ou reproduz conteúdo é responsável por verificar se tem autorização.

Para instalar um complemento Stremio ou Nuvio, cole o endereço HTTPS do `manifest.json` ou um link `stremio://`. O Brisa lê os catálogos declarados pelo complemento, inclusive esportes e outros tipos personalizados. A busca e a opção de carregar mais itens seguem o manifesto. Se o complemento indicar **Configuração pendente**, conclua a configuração no site do fornecedor e cole o link que ele gerar em **Adicionar link configurado**. A lista e sua configuração ficam no perfil em que foram adicionadas.

Ao entrar na área visível, os cartões carregam as capas, os logotipos e as notas IMDb disponíveis. O Brisa consulta o complemento, o Cinemeta e o diretório IPTV-org para preencher dados ausentes. A sinopse e as fontes aparecem abaixo do player. O tradutor local pode complementar as sinopses quando o catálogo não oferece português. Alguns itens fornecem uma ficha ou um link externo e não incluem vídeo.

A barra do player reúne reprodução, posição, volume, sala e tela cheia. Use **←** ou **→** para voltar ou avançar dez segundos, **Espaço** ou **K** para pausar e reproduzir, **M** para silenciar e **F** para tela cheia. Abra as configurações de reprodução para escolher qualidade, áudio ou legenda disponíveis para a fonte.

O modo automático ajusta a qualidade quando as opções HLS permitem. Após uma falha temporária de rede, o player tenta reconectar até uma vez ao vivo e até três vezes sob demanda. **Continuar assistindo** guarda a posição de vídeos sob demanda compatíveis no perfil. Para arquivos locais, escolha o mesmo arquivo novamente.

Abra um vídeo e clique em **Sala** na barra de controles do player. O painel permite criar uma sala com o vídeo atual ou entrar com um código de convite. No primeiro acesso, o Brisa abre um pop-up de login. Confirme o código mostrado no player para autorizar sua conta. O perfil mantém a sessão e **Sair da conta** encerra o acesso neste Brisa. O painel se recolhe ao começar a assistir em grupo. Use **Chat da sala** para ver as mensagens ou copiar um convite. Em **Meu perfil**, edite o nome usado no chat e a foto por link HTTPS. O login Google fornece o nome e a foto iniciais. A voz precisa de TURN quando as redes dos participantes impedem a conexão direta. [Configuração do servidor gratuito](party/README.md)

O catálogo embutido referencia as transmissões das emissoras e as cópias publicadas das obras. [Canal Gov](https://canalgov.ebc.com.br/) · [TV Brasil](https://tvbrasil.ebc.com.br/webtv) · [Canal Parlamento](https://www.congreso.es/es/actualidad/canal-parlamento) · [Canal Extremadura](https://www.canalextremadura.es/node/376693) · [Televisión Canaria](https://rtvc.es/en-directo/) · [Filmes da Blender Foundation](https://studio.blender.org/films/)

- **Pesquisa e desenvolvimento no Brasil e no mundo**, Daniel Dieb e Giulia Ebohon, CEPID NeuroMat. [Obra](https://commons.wikimedia.org/wiki/File:PDBrasilMundo.webm) · [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)
- **Dolmen de Soto**, María Valero García. [Obra](https://commons.wikimedia.org/wiki/File:Dolmen_de_Soto.webm) · [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)
- **Direitos humanos no Brasil**, NBR Entrevista, de 29 de abril de 2016. O player referencia o vídeo publicado sem alterações. [Obra](https://commons.wikimedia.org/wiki/File:Programa_fala_sobre_os_direitos_humanos_no_Brasil.webm) · [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)
- **L’hereu de Ca’n Pruna**, Segundo de Chomón. O player usa a versão de 480p disponibilizada pelo Wikimedia Commons. [Obra em domínio público](https://commons.wikimedia.org/wiki/File:L%27hereu_de_Ca%27n_Pruna_(1904).webm)

## Segurança e compatibilidade

A [revisão de segurança](SEGURANCA.md) descreve as verificações de origem, o filtro de rede local e a auditoria das dependências. A lista de bloqueios fica na memória durante a navegação e omite parâmetros e fragmentos dos endereços.

Passe o mouse sobre o escudo para ler o estado da conexão e saber se o filtro está pausado. Clique para abrir **Ver bloqueios e conexão**. Aberturas por clique seguem as regras de navegação e pop-ups. O filtro de recursos continua atuando sobre os scripts, pixels e outras requisições da página. Uma navegação convertida em download conserva o estado da página anterior. A consulta de atualizações envia uma requisição HTTPS ao endpoint público de releases do projeto, com a versão instalada no cabeçalho do cliente.

Sites podem detectar a ausência de recursos que esperam carregar. Anúncios entregues junto ao conteúdo podem continuar visíveis. Alguns provedores de login aplicam regras próprias a WebViews. O [inventário de paridade](PARIDADE.md) acompanha recursos como extensões, sincronização, gerenciamento de senhas e cobertura de anúncios na página.

## Desenvolver e verificar

Em um Windows x64 com Rust, ferramentas de compilação C/C++ e Node.js, execute na pasta do projeto. O script usa a toolchain local em `.toolchain` quando ela está disponível. Acrescente `-Offline` quando todos os insumos estiverem no cache.

```powershell
powershell.exe -NoProfile -File .\build.ps1 -Test -Translation
.\target\release\brisa.exe
node .\verify-browser.mjs .\target\release\brisa.exe
python .\benchmark.py --brisa .\target\release\brisa.exe --runs 3 --output .\evidence\benchmark-v1.0.json
```

Para gerar o instalador, use [Inno Setup 6](https://jrsoftware.org/inno-setup/downloads) e informe o caminho do compilador quando ele estiver fora do `PATH` ou da `.toolchain`.

```powershell
powershell.exe -NoProfile -File .\package.ps1 -Compiler 'C:\Program Files (x86)\Inno Setup 6\ISCC.exe'
```

O resultado fica em `target\distribution`. As [licenças e atribuições](installer/TERCEIROS.md) acompanham o aplicativo.

Para assinar o aplicativo e o instalador, adicione `-CodeSigningThumbprint` com a impressão digital de um certificado de assinatura de código disponível na sua conta e indique o `signtool.exe` do SDK do Windows por `-SignTool` quando ele estiver fora do PATH. O script verifica as assinaturas antes de publicar o SHA-256.

### Compilar para macOS

Em macOS com Xcode, Rust e Node.js, use `bash macos/package.sh`. A compilação gera o aplicativo universal, executa uma verificação de abertura e produz o DMG em `target/distribution`. O GitHub Actions executa o mesmo fluxo no macOS.

## Página de lançamento

Abra [a página local do Brisa](docs/index.html). O site é estático e pode ser publicado no GitHub Pages de um repositório público dedicado ao Brisa. Use o [kit de publicação](target/distribution/Brisa-1.0.20-GitHub-Pages.zip) e siga o [guia de publicação](installer/PUBLICAR.md).
