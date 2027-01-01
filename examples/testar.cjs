// Prova que o TURN atende, sem navegador e sem instalar nada (Node 18 ou mais novo).
// Para cada endereço, duas pontas pedem um relay e uma manda mensagens para a outra por ele.
//
//   TURN_SECRET=<segredo> node testar.cjs
//   TURN_SECRET=<segredo> node testar.cjs "turn:turn.outro.com.br:3478?transport=udp"
//
// Também aceita os endereços em TURN_URLS, separados por vírgula. Sai com 0 se tudo passou e com 1 se algo falhou.
// O segredo nunca é impresso.
const { createHash, createHmac, randomBytes } = require('node:crypto');
const { createSocket } = require('node:dgram');
const net = require('node:net');
const tls = require('node:tls');

const PADRAO = [
  'turn:turn.izi.tec.br:3478?transport=udp',
  'turn:turn.izi.tec.br:3478?transport=tcp',
  'turns:turn.izi.tec.br:443?transport=tcp',
];
const MENSAGENS = 20;
const COOKIE = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
// Tipos de mensagem e de atributo do STUN/TURN (RFC 8489 e RFC 8656).
const ALLOCATE = 0x0003, ALLOCATE_OK = 0x0103, REFRESH = 0x0004, PERMISSION = 0x0008, SEND = 0x0016, DATA = 0x0017;
const USERNAME = 0x0006, INTEGRITY = 0x0008, ERROR_CODE = 0x0009, LIFETIME = 0x000d, PEER = 0x0012, CONTENT = 0x0013;
const REALM = 0x0014, NONCE = 0x0015, RELAYED = 0x0016, TRANSPORT = 0x0019;

const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

function lerUrl(url) {
  const m = /^(turns?):([^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$/.exec(url.trim());
  if (!m) throw new Error('endereço inválido; use turn:host:porta?transport=udp');
  const seguro = m[1] === 'turns';
  return { host: m[2], porta: Number(m[3] ?? (seguro ? 5349 : 3478)), via: seguro ? 'tls' : (m[4] ?? 'udp') };
}

function atributo(tipo, valor) {
  const b = Buffer.alloc(4 + Math.ceil(valor.length / 4) * 4);
  b.writeUInt16BE(tipo, 0);
  b.writeUInt16BE(valor.length, 2);
  valor.copy(b, 4);
  return b;
}

// O endereço viaja embaralhado com o cookie; a mesma conta embaralha e desembaralha.
const mascarar = (b) => {
  const r = Buffer.from(b.subarray(0, 8));
  for (let i = 0; i < 2; i++) r[2 + i] ^= COOKIE[i];
  for (let i = 0; i < 4; i++) r[4 + i] ^= COOKIE[i];
  return r;
};

function montar(tipo, atributos, chave) {
  const id = randomBytes(12);
  const corpo = Buffer.concat(atributos);
  const cabecalho = Buffer.alloc(4);
  cabecalho.writeUInt16BE(tipo, 0);
  cabecalho.writeUInt16BE(corpo.length + (chave ? 24 : 0), 2);
  const semAssinatura = Buffer.concat([cabecalho, COOKIE, id, corpo]);
  if (!chave) return { id: id.toString('hex'), bytes: semAssinatura };
  const assinatura = createHmac('sha1', chave).update(semAssinatura).digest();
  return { id: id.toString('hex'), bytes: Buffer.concat([semAssinatura, atributo(INTEGRITY, assinatura)]) };
}

function abrir(b) {
  const atributos = {};
  for (let i = 20; i + 4 <= b.length; ) {
    const tamanho = b.readUInt16BE(i + 2);
    atributos[b.readUInt16BE(i)] ??= b.subarray(i + 4, i + 4 + tamanho);
    i += 4 + Math.ceil(tamanho / 4) * 4;
  }
  return { tipo: b.readUInt16BE(0), id: b.subarray(8, 20).toString('hex'), atributos };
}

class Ponta {
  constructor(destino, segredo) {
    this.destino = destino;
    // A mesma conta que o servidor do app faz para cada pessoa.
    this.usuario = `${Math.floor(Date.now() / 1000) + 600}:teste-${randomBytes(4).toString('hex')}`;
    this.senha = createHmac('sha1', segredo).update(this.usuario).digest('base64');
    this.esperas = new Map();
    this.recebidas = 0;
  }

  async ligar() {
    const { host, porta, via } = this.destino;
    const chegou = (b) => {
      const m = abrir(b);
      if (m.tipo === DATA) this.recebidas++;
      else this.esperas.get(m.id)?.(m);
    };
    if (via === 'udp') {
      const s = createSocket('udp4').on('message', chegou).on('error', () => undefined);
      this.enviar = (bytes) => s.send(bytes, porta, host, () => undefined);
      this.fechar = () => s.close();
      return;
    }
    await new Promise((ok, erro) => {
      const s = via === 'tls' ? tls.connect({ host, port: porta, servername: host, family: 4 }, ok) : net.connect({ host, port: porta, family: 4 }, ok);
      this.enviar = (bytes) => s.write(bytes);
      this.fechar = () => s.destroy();
      s.setTimeout(8000, () => { s.destroy(); erro(new Error('sem resposta: porta fechada, firewall ou DNS com proxy')); });
      s.on('error', erro);
      let resto = Buffer.alloc(0);
      s.on('data', (pedaco) => {
        resto = Buffer.concat([resto, pedaco]);
        while (resto.length >= 20 && resto.length >= 20 + resto.readUInt16BE(2)) {
          const fim = 20 + resto.readUInt16BE(2);
          chegou(resto.subarray(0, fim));
          resto = resto.subarray(fim);
        }
      });
    });
  }

  pedir(tipo, atributos) {
    const entrada = this.chave ? [atributo(USERNAME, Buffer.from(this.usuario)), atributo(REALM, this.realm), atributo(NONCE, this.nonce)] : [];
    const { id, bytes } = montar(tipo, [...atributos, ...entrada], this.chave);
    return new Promise((ok, erro) => {
      // Por UDP um pacote pode se perder: repete o mesmo pedido até a resposta.
      const repetir = this.destino.via === 'udp' ? setInterval(() => this.enviar(bytes), 800) : undefined;
      const fim = setTimeout(() => { clearInterval(repetir); erro(new Error('sem resposta: porta fechada, firewall ou DNS com proxy')); }, 7000);
      this.esperas.set(id, (m) => { clearInterval(repetir); clearTimeout(fim); this.esperas.delete(id); ok(m); });
      this.enviar(bytes);
    });
  }

  async alocar() {
    const udp = atributo(TRANSPORT, Buffer.from([17, 0, 0, 0]));
    // A primeira resposta é sempre uma recusa, que traz o realm e o nonce para assinar a segunda.
    const convite = await this.pedir(ALLOCATE, [udp]);
    this.realm = convite.atributos[REALM];
    this.nonce = convite.atributos[NONCE];
    if (!this.realm || !this.nonce) throw new Error('o servidor não pediu credencial: não parece ser este TURN');
    this.chave = createHash('md5').update(`${this.usuario}:${this.realm}:${this.senha}`).digest();
    const r = await this.pedir(ALLOCATE, [udp]);
    if (r.tipo !== ALLOCATE_OK) throw recusa(r);
    this.relay = mascarar(r.atributos[RELAYED]);
  }

  async permitir(outra) {
    const r = await this.pedir(PERMISSION, [atributo(PEER, mascarar(outra.relay))]);
    if (r.tipo !== (PERMISSION | 0x0100)) throw recusa(r);
  }

  mandar(outra, texto) {
    this.enviar(montar(SEND, [atributo(PEER, mascarar(outra.relay)), atributo(CONTENT, Buffer.from(texto))]).bytes);
  }

  async soltar() {
    if (this.relay) await this.pedir(REFRESH, [atributo(LIFETIME, Buffer.alloc(4))]).catch(() => undefined);
    this.fechar?.();
  }
}

const MOTIVOS = {
  401: 'credencial recusada: TURN_SECRET diferente do servidor, ou relógio errado',
  403: 'destino proibido: o servidor não retransmite para rede interna',
  486: 'cota desta pessoa esgotada (TURN_USER_QUOTA)',
  508: 'servidor sem portas livres',
};
function recusa(mensagem) {
  const e = mensagem.atributos[ERROR_CODE];
  const codigo = e ? e[2] * 100 + e[3] : 0;
  return Object.assign(new Error(`recusado ${codigo}: ${MOTIVOS[codigo] ?? e?.subarray(4) ?? 'sem motivo'}`), { codigo });
}

async function provar(destino, segredo) {
  const pontas = [new Ponta(destino, segredo), new Ponta(destino, segredo)];
  const [a, b] = pontas;
  try {
    for (const p of pontas) { await p.ligar(); await p.alocar(); }
    await Promise.all([a.permitir(b), b.permitir(a)]);
    for (let i = 0; i < MENSAGENS; i++) { a.mandar(b, `mensagem ${i}`); await esperar(20); }
    for (let i = 0; i < 20 && b.recebidas < MENSAGENS; i++) await esperar(100);
    // Mídia por UDP tolera perda; nenhuma mensagem é que é defeito.
    if (b.recebidas < MENSAGENS * 0.8) throw new Error(`o relay abriu, mas só chegaram ${b.recebidas} de ${MENSAGENS} mensagens: confira a faixa 49152-65535/udp no firewall`);
    return `${b.recebidas} de ${MENSAGENS} mensagens passaram pelo relay`;
  } finally {
    await Promise.all(pontas.map((p) => p.soltar()));
  }
}

async function main() {
  const segredo = process.env.TURN_SECRET;
  if (!segredo) throw new Error('Defina TURN_SECRET no ambiente. Não escreva o valor na linha de comando nem em arquivo do projeto.');
  const argumentos = process.argv.slice(2);
  const urls = argumentos.length ? argumentos : (process.env.TURN_URLS?.split(',').filter((u) => u.trim()) ?? PADRAO);
  let falhas = 0;
  for (const url of urls) {
    try {
      console.log(`OK     ${url}: ${await provar(lerUrl(url), segredo)}`);
    } catch (e) {
      falhas++;
      console.log(`FALHOU ${url}: ${e.message}`);
    }
  }
  if (falhas < urls.length) {
    const intrusa = new Ponta(lerUrl(urls[0]), `${segredo}-errado`);
    const r = await intrusa.ligar().then(() => intrusa.alocar()).then(() => 'aceitou', (e) => e.codigo);
    await intrusa.soltar();
    if (r !== 401) falhas++;
    console.log(r === 401 ? 'OK     segredo errado é recusado' : `FALHOU segredo errado: ${r}`);
  }
  process.exitCode = falhas ? 1 : 0;
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });
