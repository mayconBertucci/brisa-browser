const apiKey = process.env.BRISA_FIREBASE_API_KEY ?? "";
const googleClientId = process.env.BRISA_GOOGLE_CLIENT_ID ?? "";
export const firebaseEnabled = /^[A-Za-z0-9_-]{20,100}$/u.test(apiKey);
if (process.env.BRISA_FIREBASE_API_KEY && !firebaseEnabled) throw new Error("Chave Web do Firebase inválida.");
if (googleClientId && !/^\d+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/u.test(googleClientId)) {
  throw new Error("Identificador de cliente Google inválido.");
}
export const googleId = firebaseEnabled ? googleClientId : "";
export const AUTH_NOTICE = "Confira seu e-mail para confirmar a conta. Depois, volte para entrar.";

export class IdentityError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const googleFailures = new Map([
  ["EMAIL_EXISTS", [409, "Já existe uma conta neste e-mail. Entre pelo método usado no cadastro."]],
  ["FEDERATED_USER_ID_ALREADY_LINKED", [409, "Essa conta Google já está vinculada a outro acesso do Brisa Play."]],
  ["USER_DISABLED", [403, "O acesso desta conta ao Brisa Play foi desativado."]],
  ["INVALID_IDP_RESPONSE", [401, "O Firebase rejeitou a autorização do Google. Feche o pop-up e tente entrar novamente."]],
  ["INVALID_ID_TOKEN", [401, "A autorização do Google expirou. Abra o login novamente."]],
  ["MISSING_OR_INVALID_NONCE", [401, "O desafio desta janela de login expirou. Reabra o pop-up e tente de novo."]],
  ["OPERATION_NOT_ALLOWED", [503, "O login com Google está indisponível na configuração do Brisa Play."]],
  ["ADMIN_ONLY_OPERATION", [503, "O cadastro de novas contas está desativado no Firebase do Brisa Play."]],
  ["ADMIN_RESTRICTED_OPERATION", [503, "O cadastro de novas contas está desativado no Firebase do Brisa Play."]],
  ["UNAUTHORIZED_DOMAIN", [503, "O domínio do Brisa Play precisa ser autorizado para o login com Google."]],
  ["INVALID_CONTINUE_URI", [503, "O endereço de retorno do login Google precisa ser corrigido no Brisa Play."]],
  ["INVALID_OAUTH_CLIENT_ID", [503, "O cliente OAuth do Brisa Play precisa ser corrigido."]],
  ["API_KEY_INVALID", [503, "O Brisa Play precisa revisar a chave do Firebase usada pelo login."]],
  ["API_KEY_HTTP_REFERRER_BLOCKED", [503, "A chave do Firebase precisa permitir o acesso do serviço de login do Brisa Play."]],
  ["API_KEY_SERVICE_BLOCKED", [503, "A chave do Firebase precisa permitir o serviço de autenticação."]],
  ["SERVICE_DISABLED", [503, "O serviço de autenticação do Firebase está desativado para este projeto."]],
]);

function googleFailure(error) {
  const details = Array.isArray(error?.details) ? error.details : [];
  const reason = details.find(detail => googleFailures.has(detail?.reason))?.reason;
  const code = typeof error?.message === "string" ? error.message.match(/^[A-Z][A-Z_]{1,63}(?=\s|:|$)/u)?.[0] : null;
  const kind = googleFailures.has(reason) ? reason : googleFailures.has(code) ? code : "UNKNOWN";
  console.warn("Autenticação Google rejeitada pelo Firebase:", kind);
  return new IdentityError(...(googleFailures.get(kind) ?? [401, "O Firebase não confirmou o login com Google. Tente novamente."]));
}

async function googleIdentity(method, data, google = false) {
  const url = new URL("https://identitytoolkit.googleapis.com/v1/accounts:" + method);
  url.searchParams.set("key", apiKey);
  let response;
  try {
    response = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
      signal: AbortSignal.timeout(8_000), redirect: "error",
    });
  } catch {
    throw new IdentityError(503, "O serviço de autenticação está indisponível. Tente de novo.");
  }
  const result = await response.json().catch(() => {
    throw new IdentityError(503, "O serviço de autenticação retornou uma resposta inválida.");
  });
  if (response.ok) return result;
  if (response.status === 429 || result.error?.message?.startsWith("TOO_MANY_ATTEMPTS")) {
    throw new IdentityError(429, "Muitas tentativas de acesso. Aguarde um momento.");
  }
  if (response.status >= 500) throw new IdentityError(503, "O serviço de autenticação está indisponível.");
  if (google) throw googleFailure(result.error);
  throw new IdentityError(401, "Não foi possível entrar. Confira seus dados e a confirmação do e-mail.");
}

const webpPrefix = "data:image/webp;base64,";
// Firebase Auth stores a URL (max. 2048 characters). Keep the small thumbnail
// in the fragment so it is never sent as a request path or query string.
const avatarPrefix = new URL("/brisa-play/#brisa-webp-v1=", process.env.BRISA_PARTY_ORIGIN
  ?? process.env.RENDER_EXTERNAL_URL ?? `http://localhost:${process.env.PORT ?? 8787}`).href;
function storedPhoto(value) {
  if (!value.startsWith(webpPrefix)) return value;
  return avatarPrefix + Buffer.from(value.slice(webpPrefix.length), "base64").toString("base64url");
}

function readPhoto(value) {
  if (!value?.startsWith(avatarPrefix)) return value;
  return webpPrefix + Buffer.from(value.slice(avatarPrefix.length), "base64url").toString("base64");
}

function cleanName(value) {
  return typeof value === "string" ? value.replace(/[\p{C}]/gu, "").trim().slice(0, 48) : "";
}

async function confirmAccount(idToken, refresh, google = null, requireGoogle = false) {
  const { users } = await googleIdentity("lookup", { idToken }, !!google);
  const account = users?.[0];
  if (!account?.localId || !account.emailVerified || account.disabled) return null;
  const provider = account.providerUserInfo?.find(item => item.providerId === "google.com");
  if (requireGoogle && !provider) return null;
  const googlePhoto = provider?.photoUrl || google?.photoUrl || "";
  const googleName = cleanName(provider?.displayName) || cleanName(google?.displayName) || cleanName(google?.fullName);
  return {
    id: account.localId, email: account.email,
    username: cleanName(account.displayName) || googleName || "Participante " + account.localId.slice(-5),
    photo: readPhoto(account.photoUrl) || googlePhoto,
    googlePhoto,
    refresh,
    idToken,
  };
}

export async function emailAccount(data, action) {
  const email = typeof data.email === "string" ? data.email.trim() : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    throw new IdentityError(400, "Informe um endereço de e-mail válido.");
  }
  if (action === "reset") {
    try { await googleIdentity("sendOobCode", { requestType: "PASSWORD_RESET", email }); }
    catch (error) { if (error.status !== 401) throw error; }
    return { notice: "Se o e-mail estiver cadastrado, você receberá um link para redefinir a senha." };
  }
  const password = data.password;
  if (typeof password !== "string" || password.length < 12 || password.length > 128 || Buffer.byteLength(password) > 512) {
    throw new IdentityError(400, "Use uma senha de 12 a 128 caracteres.");
  }
  const { idToken, refreshToken } = await googleIdentity(action === "register" ? "signUp" : "signInWithPassword", {
    email, password, returnSecureToken: true,
  });
  const account = await confirmAccount(idToken, refreshToken);
  if (account) return { account };
  await googleIdentity("sendOobCode", { requestType: "VERIFY_EMAIL", idToken });
  return { notice: AUTH_NOTICE };
}

export async function signInGoogle(credential, { rawNonce, expectedNonce }, origin) {
  if (!googleId || typeof credential !== "string" || credential.length > 12000 || !rawNonce || !expectedNonce) {
    throw new IdentityError(400, "Reabra o login com Google e tente novamente.");
  }
  let claims;
  try { claims = JSON.parse(Buffer.from(credential.split(".")[1], "base64url").toString("utf8")); } catch {}
  if (!claims || claims.aud !== googleId || claims.nonce !== expectedNonce) {
    throw new IdentityError(401, "O convite de login expirou. Reabra o login com Google.");
  }
  // Google embeds the digest in its token. Firebase also needs the original
  // nonce to validate the credential along with its signature and audience.
  const result = await googleIdentity("signInWithIdp", {
    requestUri: origin + "/brisa-play/",
    postBody: new URLSearchParams({ id_token: credential, providerId: "google.com", nonce: rawNonce }).toString(),
    returnSecureToken: true,
  }, true);
  if (result.needConfirmation) throw googleFailure({ message: "EMAIL_EXISTS" });
  if (result.errorMessage) throw googleFailure({ message: result.errorMessage });
  if (result.mfaPendingCredential) {
    throw new IdentityError(403, "Esta conta exige uma verificação adicional. Use o método de acesso cadastrado.");
  }
  if (typeof result.idToken !== "string" || !result.idToken) throw googleFailure();
  // Only use fields from the credential after Firebase accepted it.
  const account = await confirmAccount(result.idToken, result.refreshToken, {
    displayName: result.displayName, fullName: result.fullName || claims.name,
    photoUrl: result.photoUrl || claims.picture,
  });
  if (!account) throw new IdentityError(401, "Use uma conta Google com e-mail verificado.");
  return { ...account, created: result.isNewUser === true };
}

export async function updateFirebaseProfile(refresh, expectedId, { username, photo }) {
  const account = await restoreFirebaseAccount(refresh);
  if (account.id !== expectedId) throw new IdentityError(401, "Entre na sua conta novamente.");
  const changes = {};
  if (username !== undefined) changes.displayName = username;
  if (photo) changes.photoUrl = storedPhoto(photo);
  else if (photo === "") changes.deleteAttribute = ["PHOTO_URL"];
  const updated = await googleIdentity("update", {
    idToken: account.idToken, ...changes, returnSecureToken: true,
  });
  if (updated.localId !== expectedId || (username !== undefined && updated.displayName !== username)
      || (photo !== undefined && (readPhoto(updated.photoUrl) || "") !== photo)) {
    throw new IdentityError(502, "Não foi possível confirmar a alteração do perfil.");
  }
  return { googlePhoto: account.googlePhoto, refresh: updated.refreshToken ?? account.refresh };
}

export async function restoreFirebaseAccount(refresh) {
  if (!firebaseEnabled || typeof refresh !== "string" || !/^[\x21-\x7e]{20,4096}$/u.test(refresh)) {
    throw new IdentityError(401, "Entre na sua conta novamente.");
  }
  const url = new URL("https://securetoken.googleapis.com/v1/token");
  url.searchParams.set("key", apiKey);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh }),
      signal: AbortSignal.timeout(8_000),
      redirect: "error",
    });
  } catch { throw new IdentityError(503, "Não foi possível verificar sua sessão. Tente novamente."); }
  if (response.status === 429 || response.status >= 500) {
    throw new IdentityError(503, "Não foi possível verificar sua sessão. Tente novamente.");
  }
  if (!response.ok) throw new IdentityError(401, "Sua sessão expirou. Entre novamente.");
  const { id_token: idToken, refresh_token: next } = await response.json();
  const account = await confirmAccount(idToken, next || refresh, null, true);
  if (!account) throw new IdentityError(401, "Entre com uma conta Google verificada.");
  return account;
}
