const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const port = 18673;
const origin = "http://127.0.0.1:" + port;
const server = spawn(process.execPath, ["party/server.mjs"], {
  env: { ...process.env, PORT: port, BRISA_PARTY_ORIGIN: origin, BRISA_PARTY_DB: ":memory:",
    BRISA_FIREBASE_API_KEY: "", BRISA_GOOGLE_CLIENT_ID: "", RENDER_EXTERNAL_URL: "" },
  stdio: ["ignore", "pipe", "inherit"],
});
async function post(user, route, data = {}, status = 200) {
  const response = await fetch(origin + "/api/" + route, {
    method: "POST", headers: { origin, cookie: user.cookie || "", "content-type": "application/json" },
    body: JSON.stringify({ accountId: user.accountId, ...data }),
  });
  const result = await response.json();
  assert.equal(response.status, status, route + " " + JSON.stringify(result));
  if (route === "register" || route === "login") {
    user.cookie = response.headers.get("set-cookie").split(";")[0];
    user.accountId = result.accountId;
  }
  return result;
}
async function run() {
  await Promise.race([once(server.stdout, "data"), once(server, "exit").then(() => { throw Error("Server stopped"); })]);
  const a = {}, b = {}, c = {};
  const login = username => ({ username, password: "local-tests-only" });
  for (const [user, name] of [[a, "alice"], [b, "bob"], [c, "carol"]]) await post(user, "register", login(name));
  const friends = (user, action = "list", data, status) => post(user, "friends", { action, ...data }, status);
  const { code } = await friends(b);
  const { contacts: [{ id }] } = await friends(a, "request", { code });
  await friends(a, "accept", { id }, 409);
  await friends(c, "accept", { id }, 404);
  const room = await post(a, "create");
  const send = () => ({ id, code: room.code });
  await friends(a, "invite", send(), 409);
  await friends(b, "accept", { id });
  await friends(a, "invite", send());
  await post(b, "logout");
  await post(b, "login", login("bob"));
  const inbox = await friends(b);
  assert(!JSON.stringify(inbox).includes(room.code));
  assert(!JSON.stringify(inbox).includes(a.accountId));
  const ticket = { friend: id, invitation: inbox.contacts[0].invitation.id };
  await post(c, "join", ticket, 404);
  await post(b, "join", ticket);
  const channel = "r/" + room.code + "/";
  await post(a,channel+"chat",{message:"Primeira mensagem"});
  const original = (await post(b,channel+"state")).messages.at(-1);
  await post(b,channel+"chat",{message:"Resposta",replyTo:original.id,reply:{name:"forged"}});
  const response = (await post(a,channel+"state")).messages.at(-1);
  assert.deepEqual(response.reply,{name:original.name,message:original.message});
  await post(b, "join", ticket, 404);
  await friends(b, "invite", send(), 403);
  await friends(a, "invite", send());
  await post(a, "r/" + room.code + "/leave");
  assert.equal((await friends(b)).contacts[0].invitation, undefined);
  await friends(b, "remove", { id });
  assert.deepEqual((await friends(a)).contacts, []);
  console.log("Friend and room invitation checks passed");
}
run().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => server.kill());
