// Egress in this hosting VM goes through an HTTP proxy (HTTPS_PROXY env).
// discord.js uses the `ws` package for its gateway connection, which does
// not read proxy env vars on its own, so direct wss connections fail with
// a TLS "wrong version number" error. Patch `ws` before discord.js loads
// so every gateway WebSocket goes through the proxy.
// No secrets here: the proxy URL comes from the process environment.
const { HttpsProxyAgent } = require('https-proxy-agent');
const wsMod = require('ws');

const proxyUrl = process.env.HTTPS_PROXY || process.env.https_proxy;
if (proxyUrl) {
  const OriginalWebSocket = wsMod.WebSocket;
  class ProxyWebSocket extends OriginalWebSocket {
    constructor(url, protocols, options = {}) {
      if (!options.agent) {
        options = { ...options, agent: new HttpsProxyAgent(proxyUrl) };
      }
      super(url, protocols, options);
    }
  }
  wsMod.WebSocket = ProxyWebSocket;
}
