/**
 * Preloaded by cli.test.mjs (node --import) to make ANY network attempt fatal.
 * Every TCP/TLS connection in Node — http, https, fetch (undici) — ends in
 * net.Socket#connect, so blocking that one method covers them all.
 */
import net from "node:net";

const deny = (what) => () => {
    process.stderr.write(`NETWORK ATTEMPT BLOCKED: ${what}\n`);
    process.exit(99);
};
net.Socket.prototype.connect = deny("net.Socket#connect");
globalThis.fetch = deny("fetch");
