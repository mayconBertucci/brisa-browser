# Salas do Brisa Play

Até seis pessoas podem entrar por convite, escolher um vídeo público compatível, reproduzir, pausar, avançar ou voltar. Cada dispositivo carrega a mídia diretamente do fornecedor quando a pessoa aceita abrir o vídeo. No ao vivo, a pausa é compartilhada. A posição exata depende da janela que cada transmissão oferece.

O serviço mantém as salas, mensagens de texto e sessões em memória. Em cada sala ficam as 60 mensagens mais recentes. O áudio usa WebRTC entre os participantes que escolherem **Ouvir sala**. O microfone só é solicitado após um clique em **Ligar microfone** e é desligado ao sair. O aplicativo desktop guarda o consentimento concedido. O controle **Meu perfil** permite editar o nome e escolher uma foto do computador, com os dados do Google como padrão quando disponíveis. Conexões diretas de voz podem revelar endereços de rede aos membros que participam do áudio.

## Teste local

Com Node.js 24 ou mais recente, na raiz do repositório, rode:

```sh
node party/server.mjs
```

Abra `http://localhost:8787/brisa-play/` em dois perfis de navegador e cadastre usuários de teste diferentes. O teste local usa SQLite. `BRISA_PARTY_DB` muda o caminho do banco. Para testar com o Firebase, configure as variáveis listadas abaixo e adicione `localhost` aos domínios autorizados do projeto.

## Hospedagem gratuita

O aplicativo usa [brisa-play.onrender.com](https://brisa-play.onrender.com/brisa-play/) ao abrir **Sala** no vídeo. Uma implantação própria do serviço oferece o player e as salas pela sua URL web.

**Entrar com Google** cria a conta do Brisa Play no primeiro acesso com uma conta Google verificada. Os acessos seguintes usam a conta vinculada no Firebase.

A configuração [render.yaml](../render.yaml) define um serviço **Free** no Render. As contas ficam no **Firebase Authentication**, no plano **Spark**. O Brisa recebe a sessão após a autenticação e guarda o identificador do perfil, o apelido escolhido para a sala e o cookie de sessão. O Firebase cuida da senha, da verificação e da recuperação por e-mail. As salas são temporárias. Se a instância gratuita do Render suspender ou reiniciar, os participantes criam outra sala e entram novamente. [Render Free](https://render.com/docs/free) · [Firebase Spark](https://firebase.google.com/pricing)

1. Crie um projeto no [Firebase Console](https://console.firebase.google.com/) no plano Spark. Em **Authentication**, habilite **E-mail/senha** e **Google**. Registre um app Web para obter a chave Web do Firebase e confira o ID do cliente OAuth Web na configuração do provedor Google.
2. Em [Render Blueprints](https://dashboard.render.com/blueprints), conecte este repositório e selecione a branch da versão que deseja subir. O manifesto usa o plano Free e pede `BRISA_FIREBASE_API_KEY` e `BRISA_GOOGLE_CLIENT_ID`. Preencha no painel do serviço.
3. Adicione a origem HTTPS do serviço Render aos domínios autorizados no Firebase e às origens JavaScript do cliente OAuth Web no [Google Cloud Console](https://console.cloud.google.com/apis/credentials). Configure a tela de consentimento do cliente Google para a audiência desejada. [Configuração do Google Identity Services](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid)
4. Abra a URL HTTPS do serviço. Teste cadastro, e-mail de confirmação, login Google e um convite com duas contas. Na implantação oficial, abra um vídeo no aplicativo e clique em **Sala**. Confirme o mesmo código no player e na janela de login. Depois de autorizar, feche e reabra o Brisa, confira a recuperação da sessão e teste **Sair da conta**.
5. O manifesto fornece um servidor STUN público. Algumas redes impedem voz direta e precisam de relay TURN. Para disponibilizar um relay administrado por você, configure `BRISA_PARTY_ICE`, `BRISA_TURN_USER` e `BRISA_TURN_CREDENTIAL` com credenciais próprias para clientes WebRTC e limites no relay. [STUN e TURN](https://developers.cloudflare.com/realtime/turn/)

## Cópia opcional das fontes online

1. Crie o banco padrão do Cloud Firestore no mesmo projeto do Firebase Authentication. Em **Regras**, adicione o bloco abaixo dentro de `match /databases/{database}/documents`. Verifique se nenhuma regra abrangente também permite acesso a essa coleção.
2. Em Render, configure `BRISA_FIREBASE_PROJECT_ID` com o ID desse projeto, implante a nova versão do serviço e atualize o aplicativo. O servidor usa o token Firebase do usuário autenticado. Não é preciso enviar credenciais administrativas ao Brisa. Sem a variável, a rota informa que a sincronização está indisponível. O servidor local com contas SQLite não oferece a opção.
3. No computador de origem, entre com o Google, abra **Meu perfil**, confira seu e-mail e abra **Sincronizar listas e complementos**. Crie uma senha distinta da senha do Google e escolha **Sincronizar agora**. No segundo computador, use a mesma conta e a mesma senha da cópia. Repita a operação ao adicionar fontes em qualquer computador.
4. Teste também uma senha incorreta e uma segunda conta em outro perfil do navegador. O segundo usuário não deve conseguir ler o documento da primeira conta. Execute `node verify-account-library.cjs` para testes locais com dados fictícios e respostas simuladas do Firestore.

```text
match /brisaLibraries/{uid} {
  function owner() {
    return request.auth != null && request.auth.uid == uid
      && request.auth.token.email_verified == true;
  }
  allow get: if owner();
  allow create, update: if owner()
    && request.resource.data.keys().hasOnly(['payload'])
    && request.resource.data.payload is string
    && request.resource.data.payload.size() <= 410000
    && request.resource.data.payload.matches('^v1[.][A-Za-z0-9+/]{64,}={0,2}$');
}
```

A sincronização é manual e aditiva. URLs, nomes e configurações básicas das fontes são cifrados no aparelho com AES-GCM e uma chave derivada por PBKDF2-SHA256. A senha da cópia não é enviada ao servidor nem guardada pelo aplicativo. Não há recuperação dessa senha. Arquivos locais, histórico e sessões ficam fora da cópia. A união de mais de 24 fontes é recusada. Se outra gravação alterar o documento durante a sincronização, repita a operação.

A biblioteca continua localmente acessível depois de sair da conta. Em computadores compartilhados, use perfis separados do navegador. Uma fonte sincronizada fica vinculada à conta de origem para evitar seu envio a outra conta. Remover uma fonte localmente não a exclui da nuvem e uma nova sincronização pode restaurá-la. Para eliminar a cópia remota ou reiniciar após esquecer a senha, o administrador do projeto deve remover apenas o documento `brisaLibraries/{uid}` da conta verificada no console do Firebase.
