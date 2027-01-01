// Gera credencial TURN efêmera (padrão coturn use-auth-secret).
// Reutilizável em qualquer app Node: MeuApê, CatTalk, futuros.
//
// Uso no servidor do app (nunca no navegador, o segredo fica no backend):
//   const { gerarCredencialTurn } = require('./credencial-efemera');
//   const { username, credential } = gerarCredencialTurn(process.env.TURN_SECRET, `meuape-${usuario.id}`);
//
// O cliente WebRTC recebe:
//   iceServers: [
//     { urls: 'stun:turn.izi.tec.br:3478' },
//     { urls: ['turn:turn.izi.tec.br:3478?transport=udp',
//              'turn:turn.izi.tec.br:3478?transport=tcp'],
//       username, credential },
//   ]
const crypto = require('node:crypto');

/**
 * @param {string} segredo  TURN_SECRET, o mesmo configurado no coturn.
 * @param {string} quem     App e pessoa, com id interno ("meuape-42"). A cota do
 *                          coturn é contada por este texto: só com o nome do app,
 *                          todos os usuários dele dividem a mesma cota.
 * @param {number} ttlSegundos  Validade da credencial (padrão 1 hora).
 */
function gerarCredencialTurn(segredo, quem, ttlSegundos = 3600) {
  if (!segredo) throw new Error('TURN_SECRET ausente');
  const expira = Math.floor(Date.now() / 1000) + ttlSegundos;
  // Formato coturn: "<timestamp-expiracao>:<identificador>"
  const username = `${expira}:${quem}`;
  const credential = crypto
    .createHmac('sha1', segredo)
    .update(username)
    .digest('base64');
  return { username, credential, expira };
}

module.exports = { gerarCredencialTurn };

if (require.main === module) {
  const segredo = process.env.TURN_SECRET || 'segredo-de-exemplo';
  console.log(gerarCredencialTurn(segredo, process.argv[2] || 'meuape-teste'));
}
