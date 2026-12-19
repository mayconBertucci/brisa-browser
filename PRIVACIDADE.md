# Privacidade no Brisa

## Dados no computador

O Brisa guarda configurações, marcadores, abas fixadas, histórico e, quando o histórico está ativo, a sessão de abas normais no perfil local do Windows. No Mac, a versão AppKit usa o armazenamento do WebKit. O motor WebView2 usa o perfil do Windows para armazenar dados de sites, como cookies e cache. Você pode apagar visitas no **Histórico** e desativar **Guardar histórico** em **Configurações › Navegação**.

As abas privadas usam uma sessão InPrivate do WebView2. As visitas dessas abas ficam fora do histórico do Brisa. Os arquivos baixados continuam na pasta de destino depois que você fecha a aba.

Os favoritos do Brisa Play ficam no perfil local. A lista guarda identificadores derivados dos títulos e das fontes. Pessoas com acesso a esse perfil podem ver as preferências.

## Conexões com serviços

- **Catálogo e complementos.** Ao abrir o Brisa Play, as capas podem ser carregadas de images.metahub.space. Ao abrir os complementos instalados ou o diagnóstico, o Brisa consulta os manifestos ativos, inclusive os endereços personalizados, diretamente nos servidores configurados. Os servidores recebem o IP da conexão. A verificação não inicia vídeos. Desative uma fonte para interromper essas verificações. Os resultados ficam temporariamente na memória. O botão de trailer abre o YouTube.
- **Brisa Play TV experimental.** O receptor com PIN e a sincronização usam HTTP local sem criptografia. Use apenas em redes privadas de confiança e encerre a transmissão ao terminar.

- **Páginas e pesquisas.** Ao navegar, o navegador comunica-se com os sites visitados. Ao pesquisar, envia o termo ao buscador selecionado. Com o Google selecionado, **Sugestões do Google ao digitar** envia termos parciais ao Google para obter sugestões em abas normais. Você pode desativar essa opção em **Configurações › Navegação**. [Política de Privacidade do Google](https://policies.google.com/privacy?hl=pt-BR)
- **Atualizações.** No perfil padrão, o Brisa consulta as releases públicas do GitHub ao abrir e periodicamente. A requisição inclui a versão do Brisa no identificador do cliente. [Política de Privacidade do GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)
- **Tradução.** Na primeira tradução para um idioma sem modelo no computador, o Brisa baixa o modelo correspondente. O processamento do texto da página ou da seleção ocorre localmente.
- **Visualizador de Markdown.** O texto colado e os arquivos escolhidos para a prévia são processados localmente. A prévia mostra a descrição de imagens sem buscá-las. Você pode abrir um link HTTP ou HTTPS com um clique.
- **Player de vídeo.** O Brisa solicita a transmissão, lista remota ou complemento diretamente ao fornecedor que você escolheu. O perfil guarda os endereços das listas e dos complementos, inclusive parâmetros no endereço, os arquivos M3U importados e a seleção da biblioteca. Arquivos de vídeo ficam na aba. O perfil mantém a sessão das salas até você sair da conta e guarda até 24 posições de vídeos sob demanda. Para retomar vídeos locais, guarda nome, tamanho e data do arquivo. Para retomar vídeos remotos, guarda o endereço quando ele não inclui parâmetros. As janelas privadas usam armazenamento temporário. Use **Remover lista**, **Sair da conta** ou remova itens em **Continuar assistindo** para limpar esses dados.
- **Transmissão para TV no Windows.** Ao abrir o seletor, o Windows procura aparelhos DLNA na rede local. Ao escolher uma TV, o Brisa pode servir o vídeo por HTTP na rede local com endereço temporário e acesso limitado ao IP da TV. Para HLS, o aparelho recebe o endereço da mídia, que pode incluir uma chave de acesso. Use apenas em redes e aparelhos de confiança. Fechar o player encerra o envio pelo computador.
- **Salas do Brisa Play.** O nome e a foto da conta Google podem preencher seu perfil. Se escolher outra foto, o Brisa reduz a imagem e envia a miniatura ao serviço de perfil ao salvar. Outros participantes veem seu nome e sua foto. O servidor de salas mantém os convites, as sessões, os apelidos, a reprodução e as mensagens em memória. Se o Firebase estiver configurado, o serviço do Google autentica a conta por e-mail ou login Google. Seu e-mail não é mostrado na sala. O microfone depende da sua permissão. A voz usa WebRTC e pode compartilhar endereços de rede entre os participantes do áudio. [Privacidade do Google](https://policies.google.com/privacy?hl=pt-BR)
- **Motor e proteção.** O Brisa usa o Microsoft Edge WebView2 e mantém o Microsoft Defender SmartScreen habilitado por padrão. O motor pode enviar à Microsoft informações de diagnóstico e de reputação de sites ou downloads. O Windows oferece controles para os dados opcionais de diagnóstico. [Dados e privacidade no WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy) · [Política de Privacidade da Microsoft](https://privacy.microsoft.com/pt-br/privacystatement)

## Brisa Play 1.0.20

O histórico local inclui episódios assistidos e posições de reprodução. O receptor pareado pode receber informações do vídeo e carregar miniaturas de fontes externas na rede. Na indisponibilidade da API de perfil, nome e foto podem ficar salvos apenas no dispositivo. Quando o serviço está disponível, as personalizações são enviadas ao serviço da conta ao salvar.
