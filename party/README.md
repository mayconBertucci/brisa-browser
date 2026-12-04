# Salas do Brisa Play

Até seis pessoas podem entrar por convite, escolher um vídeo público compatível, reproduzir, pausar, avançar ou voltar. Cada dispositivo carrega a mídia diretamente do fornecedor quando a pessoa aceita abrir o vídeo. No ao vivo, a pausa é compartilhada. A posição exata depende da janela que cada transmissão oferece.

O serviço mantém as salas, mensagens de texto e sessões em memória. Em cada sala ficam as 60 mensagens mais recentes. O áudio usa WebRTC entre os participantes que escolherem **Ouvir sala**. O microfone só é solicitado após um clique em **Ligar microfone** e é desligado ao sair. Conexões diretas de voz podem revelar endereços de rede aos membros que participam do áudio.

## Teste local

Com Node.js 24 ou mais recente, na raiz do repositório, rode:

```sh
node party/server.mjs
```

Abra `http://localhost:8787/brisa-play/` em dois perfis de navegador e cadastre usuários de teste diferentes. O teste local usa SQLite. `BRISA_PARTY_DB` muda o caminho do banco. Para testar com o Firebase, configure as variáveis listadas abaixo e adicione `localhost` aos domínios autorizados do projeto.

## Hospedagem gratuita

O endereço oficial é [brisa-play.onrender.com](https://brisa-play.onrender.com/brisa-play/). O aplicativo preenche esse servidor ao abrir **Sala** pela primeira vez e permite trocar o endereço para uma instalação própria.

A configuração [render.yaml](../render.yaml) define um serviço **Free** no Render. As contas ficam no **Firebase Authentication**, no plano **Spark**. O Brisa recebe a sessão após a autenticação e guarda o identificador do perfil, o apelido escolhido para a sala e o cookie de sessão. O Firebase cuida da senha, da verificação e da recuperação por e-mail. As salas são temporárias. Se a instância gratuita do Render suspender ou reiniciar, os participantes criam outra sala e entram novamente. [Render Free](https://render.com/docs/free) · [Firebase Spark](https://firebase.google.com/pricing)

1. Crie um projeto no [Firebase Console](https://console.firebase.google.com/) no plano Spark. Em **Authentication**, habilite **E-mail/senha** e **Google**. Registre um app Web para obter a chave Web do Firebase e confira o ID do cliente OAuth Web na configuração do provedor Google.
2. Em [Render Blueprints](https://dashboard.render.com/blueprints), conecte este repositório e selecione a branch da versão que deseja subir. O manifesto usa o plano Free e pede `BRISA_FIREBASE_API_KEY` e `BRISA_GOOGLE_CLIENT_ID`. Preencha no painel do serviço.
3. Adicione a origem HTTPS do serviço Render aos domínios autorizados no Firebase e às origens JavaScript do cliente OAuth Web no [Google Cloud Console](https://console.cloud.google.com/apis/credentials). Configure a tela de consentimento do cliente Google para a audiência desejada. [Configuração do Google Identity Services](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)
4. Abra a URL HTTPS do serviço. Teste cadastro, e-mail de confirmação, login Google e um convite com duas contas. Informe o endereço no botão **Sala** do Brisa Play. Abra o link de autorização no navegador padrão, confirme o mesmo código nas duas janelas e volte para a aba do vídeo. O chat e os controles da sala ficam junto do vídeo. Depois da autorização, o player usa um acesso temporário à API de salas. O navegador padrão mantém as credenciais de login.
5. O manifesto fornece um servidor STUN público. Algumas redes impedem voz direta e precisam de relay TURN. Para disponibilizar um relay administrado por você, configure `BRISA_PARTY_ICE`, `BRISA_TURN_USER` e `BRISA_TURN_CREDENTIAL` com credenciais próprias para clientes WebRTC e limites no relay. [STUN e TURN](https://developers.cloudflare.com/realtime/turn/)
