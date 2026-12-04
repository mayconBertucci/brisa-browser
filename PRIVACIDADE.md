# Privacidade no Brisa

## Dados no computador

O Brisa guarda configurações, marcadores, abas fixadas e histórico no perfil local do Windows. No Mac, a versão AppKit usa o armazenamento do WebKit. O motor WebView2 usa o perfil do Windows para armazenar dados de sites, como cookies e cache. Você pode apagar visitas no **Histórico** e desativar **Guardar histórico** em **Configurações › Navegação**.

As abas privadas usam uma sessão InPrivate do WebView2. As visitas dessas abas ficam fora do histórico do Brisa. Os arquivos baixados continuam na pasta de destino depois que você fecha a aba.

## Conexões com serviços

- **Páginas e pesquisas.** Ao navegar, o navegador comunica-se com os sites visitados. Ao pesquisar, envia o termo ao buscador selecionado. Com o Google selecionado, **Sugestões do Google ao digitar** envia termos parciais ao Google para obter sugestões em abas normais. Você pode desativar essa opção em **Configurações › Navegação**. [Política de Privacidade do Google](https://policies.google.com/privacy?hl=pt-BR)
- **Atualizações.** No perfil padrão, o Brisa consulta as releases públicas do GitHub ao abrir e periodicamente. A requisição inclui a versão do Brisa no identificador do cliente. [Política de Privacidade do GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement)
- **Tradução.** Na primeira tradução para um idioma sem modelo no computador, o Brisa baixa o modelo correspondente. O processamento do texto da página ou da seleção ocorre localmente.
- **Visualizador de Markdown.** O texto colado e os arquivos escolhidos para a prévia são processados localmente. A prévia mostra a descrição de imagens sem buscá-las. Você pode abrir um link HTTP ou HTTPS com um clique.
- **Player de vídeo.** O Brisa solicita a transmissão ou lista remota diretamente ao fornecedor que você escolheu. Arquivos de vídeo e listas locais ficam na aba. Listas remotas sem parâmetros de acesso e o endereço do servidor de salas escolhido podem ser lembrados no perfil. A autorização da conta fica em memória na aba. O perfil mantém até 24 posições de vídeos sob demanda. Em vídeos locais, guarda nome, tamanho e data do arquivo. Em vídeos remotos, guarda o endereço quando ele não inclui parâmetros. As janelas privadas usam armazenamento temporário. Você pode remover itens em **Continuar assistindo**.
- **Salas do Brisa Play.** O servidor de salas mantém os convites, as sessões, os apelidos, a reprodução e as mensagens em memória. Se o Firebase estiver configurado, o serviço do Google autentica a conta por e-mail ou login Google. Seu e-mail não é mostrado na sala. O microfone depende da sua permissão. A voz usa WebRTC e pode compartilhar endereços de rede entre os participantes do áudio. [Privacidade do Google](https://policies.google.com/privacy?hl=pt-BR)
- **Motor e proteção.** O Brisa usa o Microsoft Edge WebView2 e mantém o Microsoft Defender SmartScreen habilitado por padrão. O motor pode enviar à Microsoft informações de diagnóstico e de reputação de sites ou downloads. O Windows oferece controles para os dados opcionais de diagnóstico. [Dados e privacidade no WebView2](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/data-privacy) · [Política de Privacidade da Microsoft](https://privacy.microsoft.com/pt-br/privacystatement)
