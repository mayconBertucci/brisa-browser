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

async function googleIdentity(method, data) {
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
  const result = await response.json();
  if (response.ok) return result;
  if (response.status === 429 || result.error?.message?.startsWith("TOO_MANY_ATTEMPTS")) {
    throw new IdentityError(429, "Muitas tentativas de acesso. Aguarde um momento.");
  }
  if (response.status >= 500) throw new IdentityError(503, "O serviço de autenticação está indisponível.");
  throw new IdentityError(401, "Não foi possível entrar. Confira seus dados e a confirmação do e-mail.");
}

async function confirmAccount(idToken) {
  const { users } = await googleIdentity("lookup", { idToken });
  const account = users?.[0];
  if (!account?.localId || !account.emailVerified) return null;
  return { id: account.localId, username: "Participante " + account.localId.slice(-5) };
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
  const { idToken } = await googleIdentity(action === "register" ? "signUp" : "signInWithPassword", {
    email, password, returnSecureToken: true,
  });
  const account = await confirmAccount(idToken);
  if (account) return { account };
  await googleIdentity("sendOobCode", { requestType: "VERIFY_EMAIL", idToken });
  return { notice: AUTH_NOTICE };
}

export async function signInGoogle(credential, nonce, origin) {
  if (!googleId || typeof credential !== "string" || credential.length > 12000 || !nonce) {
    throw new IdentityError(400, "Reabra o login com Google e tente novamente.");
  }
  let claims;
  try { claims = JSON.parse(Buffer.from(credential.split(".")[1], "base64url").toString("utf8")); } catch {}
  if (!claims || claims.aud !== googleId || claims.nonce !== nonce) {
    throw new IdentityError(401, "O convite de login expirou. Reabra o login com Google.");
  }
  // Firebase verifies the Google signature and checks that this OAuth client belongs to the project.
  const { idToken } = await googleIdentity("signInWithIdp", {
    requestUri: origin + "/brisa-play/",
    postBody: new URLSearchParams({ id_token: credential, providerId: "google.com" }).toString(),
    returnSecureToken: true,
  });
  const account = await confirmAccount(idToken);
  if (!account) throw new IdentityError(401, "Use uma conta Google com e-mail verificado.");
  return account;
}
