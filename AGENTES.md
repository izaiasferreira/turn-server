# Servidor TURN: instruções para o agente

Este arquivo basta para você configurar o TURN num app ou subir um servidor novo. A versão atual fica sempre em:

```
https://raw.githubusercontent.com/izaiasferreira/turn-server/main/AGENTES.md
```

O TURN retransmite o áudio e o vídeo de ligações WebRTC quando as duas pessoas não conseguem se conectar direto, como num
4G falando com um Wi-Fi de empresa. Sem ele, a ligação toca, mas fica muda.

## Qual é o seu trabalho

| Pediram | Faça |
|---|---|
| Ligar um app, ou a ligação não fecha entre redes diferentes | **Parte A.** Já existe um servidor no ar, em `turn.izi.tec.br`, para todos os apps. É quase sempre este caso |
| Subir um servidor TURN novo, em outra máquina | **Parte B**, e depois a A com o endereço novo |
| Colocar reuniões por vídeo num app | Nenhuma das duas. Use o Gedai Meet, que já traz o TURN: <https://meet.izi.tec.br/integracao.md> |

## Regras que não podem ser quebradas

1. **O `TURN_SECRET` fica só no servidor.** Nunca no navegador, no app de celular, no repositório ou em log. O aparelho recebe
   apenas `username` e `credential`, que vencem.
2. **Não peça o valor do segredo na conversa.** O responsável o copia do painel do Dokploy, no serviço `turn`, para o servidor
   do app. Para saber se existe, confira só se a variável está definida.
3. **A rota que entrega a credencial exige login.** Aberta, qualquer um usaria a banda do servidor.
4. **O identificador é de cada pessoa**, com id interno: `cenos-42`. Só com o nome do app, todos dividem a mesma cota e as
   ligações falham juntas. Nunca use nome, telefone ou e-mail, porque ele aparece no log.
5. **Não suba um segundo TURN na mesma máquina**, nem troque o segredo do que está no ar: todos os apps usam o mesmo.

---

# Parte A: ligar um app

## 1. Variáveis no servidor do app

```sh
TURN_URLS=turn:turn.izi.tec.br:3478?transport=udp,turn:turn.izi.tec.br:3478?transport=tcp,turns:turn.izi.tec.br:443?transport=tcp
STUN_URLS=stun:turn.izi.tec.br:3478
TURN_SECRET=<o responsável preenche>
```

Mantenha os três endereços, nesta ordem. O navegador usa o melhor que a rede da pessoa deixar passar: UDP é o mais rápido, e
a 443 atravessa redes que só liberam a web. Quem atende a 443 é a entrada do Gedai Meet; se ela sair do ar, os outros dois
continuam.

## 2. Gerar a credencial, no servidor

```
username   = "<validade em segundos unix>:<app>-<id da pessoa>"
credential = base64( HMAC-SHA1( chave = TURN_SECRET, mensagem = username ) )
```

```js
const { createHmac } = require('node:crypto');

function servidoresIce(pessoaId, validadeSegundos = 6 * 3600) {
  const username = `${Math.floor(Date.now() / 1000) + validadeSegundos}:cenos-${pessoaId}`; // troque "cenos" pelo seu app
  const credential = createHmac('sha1', process.env.TURN_SECRET).update(username).digest('base64');
  return [
    { urls: process.env.STUN_URLS.split(',') },
    { urls: process.env.TURN_URLS.split(','), username, credential },
  ];
}

// Depois do login do app.
rotas.get('/ligacoes/ice', (req, res) => {
  res.set('cache-control', 'no-store').json({ iceServers: servidoresIce(req.usuario.id) });
});
```

Em projeto com `import`, troque só a primeira linha. Em outra linguagem, confira a sua conta com este exemplo:

| Entrada | Valor |
|---|---|
| segredo | `segredo-de-exemplo` |
| username | `1798656000:cenos-42` |
| **credential** | `DfZX/zWfCyqwEJ4PWw9yLG6rzZ4=` |

Erros comuns: decodificar o segredo como hexadecimal (ele entra como texto), usar SHA-256 no lugar de SHA-1, e base64 no
formato de URL ou sem o `=` do fim.

A validade precisa cobrir a ligação inteira, porque quem cai e volta usa a mesma credencial. Seis horas servem para quase tudo.

## 3. Usar no aparelho

```js
const { iceServers } = await (await fetch('/ligacoes/ice')).json();
const pc = new RTCPeerConnection({ iceServers });
```

Peça a credencial a cada ligação; não a guarde. Se o app usa uma biblioteca (simple-peer, PeerJS, React Native WebRTC), passe
a mesma lista na opção `iceServers` dela.

## 4. Provar que funciona

**Primeiro, sem navegador.** Este teste usa o segredo do ambiente, abre o relay pelos três endereços e manda mensagens por ele:

```sh
curl -fsSLO https://raw.githubusercontent.com/izaiasferreira/turn-server/main/examples/testar.cjs
node testar.cjs
```

Rode onde o `TURN_SECRET` já está definido, como o servidor do app. Não o escreva na linha de comando. Saída esperada:

```
OK     turn:turn.izi.tec.br:3478?transport=udp: 20 de 20 mensagens passaram pelo relay
OK     turn:turn.izi.tec.br:3478?transport=tcp: 20 de 20 mensagens passaram pelo relay
OK     turns:turn.izi.tec.br:443?transport=tcp: 20 de 20 mensagens passaram pelo relay
OK     segredo errado é recusado
```

Apague o arquivo depois; ele não faz parte do app.

**Depois, no app.** Force o caminho pelo TURN e veja se a ligação fecha com áudio:

```js
new RTCPeerConnection({ iceServers, iceTransportPolicy: 'relay' }); // só no teste: tire antes de entregar
```

Em `pc.getStats()`, o candidato local em uso precisa ter `relayProtocol`. O `candidateType` pode aparecer como `relay` ou como
`prflx`; os dois estão certos.

## Quando não funciona

| Sinal | Causa provável |
|---|---|
| `401` no teste | Segredo diferente do servidor, ou relógio do servidor do app errado |
| `sem resposta` | Porta bloqueada na rede de onde você testa, ou DNS passando por proxy (no Cloudflare, tem de ser nuvem cinza) |
| O relay abre, mas não chega mensagem | Faixa `49152-65535/udp` fechada no firewall do servidor TURN |
| `403` | O outro lado anunciou um IP interno. O TURN se recusa a retransmitir para rede interna, de propósito |
| `486` | A mesma pessoa passou de 30 relays abertos. Veja se o identificador é de cada pessoa |
| O teste passa, mas no app fica mudo | O `iceServers` não chegou ao `RTCPeerConnection`, ou a credencial venceu |

## Antes de dizer que terminou

- [ ] `TURN_SECRET` não aparece no repositório, no código enviado ao aparelho nem em log.
- [ ] A rota da credencial recusa quem não está logado.
- [ ] `testar.cjs` passa com as variáveis do app.
- [ ] Uma ligação fecha com `iceTransportPolicy: 'relay'`, e essa linha saiu do código entregue.
- [ ] Você disse ao responsável o que não conseguiu testar, como um celular no 4G falando com um Wi-Fi.

---

# Parte B: subir um servidor novo

Precisa de um servidor Linux com IP público e Docker. O repositório é <https://github.com/izaiasferreira/turn-server>: coturn 4.6,
configurado só por variáveis de ambiente.

## 1. Peça ao responsável

- Um nome, como `turn.empresa.com.br`, com registro `A` para o IP do servidor. No Cloudflare, **nuvem cinza**: o proxy não
  passa TURN.
- Estas portas abertas no firewall do servidor **e** no painel do provedor:

| Porta | Para quê |
|---|---|
| `3478/udp` e `3478/tcp` | Entrada do TURN e do STUN |
| `49152-65535/udp` | Áudio e vídeo retransmitidos |
| `5349/tcp` | Só se usar certificado próprio |

Com `ufw`: `sudo ufw allow 3478 && sudo ufw allow 49152:65535/udp`.

Antes de subir, veja se a porta está livre: `sudo ss -lntu | grep 3478` não pode mostrar nada.

## 2. Variáveis

| Variável | Valor | Precisa? |
|---|---|---|
| `TURN_SECRET` | Saída de `openssl rand -hex 32`, criada no próprio servidor | Sim |
| `TURN_REALM` | O nome, `turn.empresa.com.br` | Sim |
| `TURN_EXTERNAL_IP` | O IP público | Sim |
| `TURN_LISTENING_IP` | O mesmo IP público, se ele está direto no servidor. Atrás de NAT, o IP interno | Recomendado |
| `TURN_MAX_BPS` | Bytes por segundo, por relay. Padrão `1000000` (8 Mbps). Só áudio: `125000` | Não |
| `TURN_USER_QUOTA` | Relays por pessoa. Padrão `30` | Não |
| `TURN_TOTAL_QUOTA` | Relays no servidor inteiro. Padrão `6000` | Não |

Atrás de NAT, `TURN_EXTERNAL_IP` pode ser `IP_PUBLICO/IP_INTERNO`.

## 3. Subir

O coturn precisa usar a **rede do servidor**. Publicar milhares de portas UDP pelo Docker é lento e falha.

**Dokploy, tipo Application** (como está o `turn.izi.tec.br`): origem neste repositório, construção por Dockerfile, e em
*Advanced → Swarm Settings*:

- *Network*: `[{"Target":"host"}]`
- *Update Config*: `{"Parallelism":1,"Order":"stop-first"}`, para a versão nova só subir depois que a antiga soltar a porta
- rede `dokploy-network` desligada

Sem isso o serviço aparece como no ar, mas ninguém de fora o alcança. Não cadastre domínio no Dokploy: TURN não é site.

**Dokploy, tipo Compose:** use o `docker-compose.yml`, que já traz `network_mode: host`.

**Sem Dokploy:**

```sh
git clone https://github.com/izaiasferreira/turn-server.git && cd turn-server
cp .env.example .env && chmod 600 .env   # preencha; o .env não vai para o repositório
docker compose up -d --build
```

## 4. Conferir

1. `docker ps` mostra o contêiner como `healthy`.
2. De **outra** máquina, com o `TURN_SECRET` no ambiente:
   `node testar.cjs "turn:turn.empresa.com.br:3478?transport=udp" "turn:turn.empresa.com.br:3478?transport=tcp"`.
   Testar de dentro do próprio servidor não prova o firewall.
3. Siga a Parte A com o endereço novo.

Cada atualização reinicia o coturn e derruba por alguns segundos as ligações que passam por ele. Atualize fora do horário de uso.

## TLS na 443 (opcional)

Serve a redes que só liberam a web. Há dois jeitos:

- **Dividindo a 443 com sites, pelo Traefik:** um roteador TCP com ``HostSNI(`turn.empresa.com.br`)`` e TLS, apontando para a
  3478 por TCP. É o que está em uso no `turn.izi.tec.br`. Com ele, esse nome não pode servir mais nenhum site.
- **Certificado próprio, na 5349:** monte os arquivos em `/certs`, legíveis pelo usuário do contêiner, e defina
  `TURN_CERT_FILE` e `TURN_KEY_FILE`. O endereço vira `turns:turn.empresa.com.br:5349?transport=tcp`. Este jeito ainda não foi
  testado: prove com o `testar.cjs` antes de usar.
