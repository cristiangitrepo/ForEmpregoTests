'use strict';

// Red peer to peer entre navegadores con salas identificadas por un ID de
// sesión de 8 caracteres (p. ej. "K7M2QX9A").
//
// Topología en estrella:
//  - El ANFITRIÓN pulsa «Generar ID», abre la sala y hace de nodo central:
//    acepta a cada alumno y reenvía los resultados a todos (gossip).
//  - Los INVITADOS escriben el ID y se conectan solo al anfitrión.
//
// Un navegador no puede aceptar conexiones entrantes, así que el emparejamiento
// WebRTC (oferta/respuesta SDP, ~2 KB) se intercambia a través de un broker
// MQTT público usando el ID como nombre de sala. El broker solo interviene
// unos segundos durante la conexión: los resultados del ranking viajan
// directamente entre navegadores por WebRTC DataChannels.
window.PeerNetwork = (() => {
    // Brokers MQTT públicos con WebSocket seguro. El anfitrión escucha en todos
    // los que estén disponibles y el invitado los prueba en orden.
    const BROKERS = [
        'wss://broker.emqx.io:8084/mqtt',
        'wss://broker.hivemq.com:8884/mqtt',
        'wss://test.mosquitto.org:8081/mqtt'
    ];
    const TOPIC_ROOT = 'testplatform-p2p/v1';
    const RTC_CONFIG = { iceServers: [] }; // red local: sin STUN/TURN
    const ICE_GATHER_TIMEOUT = 4000;
    const JOIN_RETRY_MS = 3000;
    const JOIN_ATTEMPTS = 3; // ~9 s por broker antes de concluir que la sala no existe
    const PEER_CONNECT_TIMEOUT = 20000;
    const PENDING_TIMEOUT = 60000;
    const BROKER_RECONNECT_MS = 5000;
    const MAX_PEERS = 60;
    const MAX_MESSAGE_LENGTH = 512 * 1024;
    const MAX_SIGNAL_LENGTH = 32 * 1024;
    const SESSION_ID = /^[A-Z0-9]{8}$/;
    const PEER_KEY = /^[A-Z0-9]{12}$/;
    const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I para dictarlo sin errores

    const peers = new Map(); // id interno -> { id, pc, channel, userId }
    const connections = new Set(); // todas las RTCPeerConnection vivas
    const listeners = { open: new Set(), message: new Set(), peers: new Set(), state: new Set() };
    const hostPending = new Map(); // peerKey del invitado -> { pc, offer }
    let brokerClients = [];
    let localUserId = '';
    let role = 'idle'; // idle | connecting-host | hosting | joining | guest
    let sessionId = null;
    let generation = 0; // invalida operaciones asíncronas tras salir de una sala

    const supported = typeof RTCPeerConnection === 'function' && typeof WebSocket === 'function';

    function init(userId) {
        localUserId = userId;
    }

    function on(event, callback) {
        listeners[event].add(callback);
    }

    function emit(event, ...args) {
        listeners[event].forEach(callback => {
            try {
                callback(...args);
            } catch (error) {
                console.error(error);
            }
        });
    }

    function setState(nextRole, nextSession = sessionId) {
        role = nextRole;
        sessionId = nextSession;
        emit('state', getState());
    }

    const getState = () => ({ role, sessionId, brokers: brokerClients.length });

    function randomString(length) {
        const bytes = crypto.getRandomValues(new Uint8Array(length));
        return Array.from(bytes, byte => ALPHABET[byte % ALPHABET.length]).join('');
    }

    const topic = (session, ...parts) => [TOPIC_ROOT, session, ...parts].join('/');

    function parseSignal(payload) {
        if (typeof payload !== 'string' || payload.length > MAX_SIGNAL_LENGTH) return null;
        try {
            const message = JSON.parse(payload);
            return message && typeof message.type === 'string' ? message : null;
        } catch {
            return null;
        }
    }

    // ----- WebRTC -----
    function waitForIce(pc) {
        return new Promise(resolve => {
            if (pc.iceGatheringState === 'complete') return resolve();
            const timeout = setTimeout(resolve, ICE_GATHER_TIMEOUT);
            pc.addEventListener('icegatheringstatechange', () => {
                if (pc.iceGatheringState === 'complete') {
                    clearTimeout(timeout);
                    resolve();
                }
            });
        });
    }

    function createConnection() {
        const pc = new RTCPeerConnection(RTC_CONFIG);
        connections.add(pc);
        pc.addEventListener('connectionstatechange', () => {
            if (pc.connectionState === 'failed' || pc.connectionState === 'closed') closeConnection(pc);
        });
        return pc;
    }

    function closeConnection(pc) {
        connections.delete(pc);
        try { pc.close(); } catch { /* ya cerrada */ }
    }

    function setupChannel(pc, channel, onOpen = () => {}) {
        const peer = { id: randomString(10), pc, channel, userId: null };

        channel.addEventListener('open', () => {
            peers.set(peer.id, peer);
            send(peer, { type: 'hello', userId: localUserId });
            onOpen(peer);
            emit('peers', list());
            emit('open', peer);
        });

        channel.addEventListener('message', event => {
            if (typeof event.data !== 'string' || event.data.length > MAX_MESSAGE_LENGTH) return;
            let message;
            try {
                message = JSON.parse(event.data);
            } catch {
                return;
            }
            if (!message || typeof message.type !== 'string') return;
            if (message.type === 'hello') {
                if (typeof message.userId === 'string') peer.userId = message.userId.slice(0, 20);
                emit('peers', list());
                return;
            }
            emit('message', message, peer);
        });

        channel.addEventListener('close', () => {
            const wasPeer = peers.delete(peer.id);
            closeConnection(pc);
            if (!wasPeer) return;
            emit('peers', list());
            // Si el invitado pierde al anfitrión, sale de la sala
            if (role === 'guest' && peers.size === 0) setState('idle', null);
        });
    }

    // ----- Anfitrión -----
    async function connectHostBroker(url, session, token) {
        const client = await MiniMqtt.connect(url);
        if (token !== generation) {
            client.close();
            return null;
        }
        client.subscribe(topic(session, 'host'), payload => onHostSignal(client, session, payload));
        client.onClose(() => {
            brokerClients = brokerClients.filter(item => item !== client);
            emit('state', getState());
            scheduleReconnect(url, session, token);
        });
        return client;
    }

    // Si el broker corta la conexión, se reintenta para seguir aceptando invitados
    function scheduleReconnect(url, session, token) {
        setTimeout(async () => {
            if (token !== generation) return;
            try {
                const client = await connectHostBroker(url, session, token);
                if (client) {
                    brokerClients.push(client);
                    emit('state', getState());
                }
            } catch {
                scheduleReconnect(url, session, token);
            }
        }, BROKER_RECONNECT_MS);
    }

    async function host() {
        leave();
        const token = generation;
        const session = randomString(8);
        setState('connecting-host', session);
        const results = await Promise.allSettled(BROKERS.map(url => connectHostBroker(url, session, token)));
        if (token !== generation) return null;
        brokerClients = results.filter(result => result.status === 'fulfilled' && result.value)
            .map(result => result.value);
        if (!brokerClients.length) {
            setState('idle', null);
            throw new Error('No se pudo contactar con ningún servidor de emparejamiento. Comprueba la conexión a Internet.');
        }
        setState('hosting', session);
        return session;
    }

    async function onHostSignal(client, session, payload) {
        const message = parseSignal(payload);
        if (!message || role !== 'hosting' || session !== sessionId) return;
        const { from } = message;
        if (typeof from !== 'string' || !PEER_KEY.test(from)) return;

        if (message.type === 'join') {
            const pending = hostPending.get(from);
            if (pending) {
                // Reintento del invitado: se reenvía la misma oferta
                if (pending.offer) client.publish(topic(session, 'peer', from), pending.offer);
                return;
            }
            if (peers.size + hostPending.size >= MAX_PEERS) return;

            const pc = createConnection();
            const entry = { pc, offer: null };
            hostPending.set(from, entry);
            setupChannel(pc, pc.createDataChannel('ranking'), () => hostPending.delete(from));
            setTimeout(() => {
                if (hostPending.get(from) === entry) {
                    hostPending.delete(from);
                    closeConnection(pc);
                }
            }, PENDING_TIMEOUT);
            try {
                await pc.setLocalDescription(await pc.createOffer());
                await waitForIce(pc);
            } catch (error) {
                hostPending.delete(from);
                closeConnection(pc);
                return;
            }
            if (hostPending.get(from) !== entry) return;
            entry.offer = JSON.stringify({ type: 'offer', sdp: pc.localDescription.sdp, hostUserId: localUserId });
            client.publish(topic(session, 'peer', from), entry.offer);
        } else if (message.type === 'answer' && typeof message.sdp === 'string') {
            const entry = hostPending.get(from);
            if (!entry || entry.pc.signalingState !== 'have-local-offer') return;
            try {
                await entry.pc.setRemoteDescription({ type: 'answer', sdp: message.sdp });
            } catch (error) {
                console.warn('Respuesta no válida de un invitado:', error.message);
            }
        }
    }

    // ----- Invitado -----
    function normalizeSessionId(value) {
        return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    }

    async function join(rawId) {
        const session = normalizeSessionId(rawId);
        if (!SESSION_ID.test(session)) {
            throw new Error('El ID de sesión debe tener 8 letras o números.');
        }
        leave();
        const token = generation;
        const peerKey = randomString(12);
        setState('joining', session);
        let lastError = null;

        for (const url of BROKERS) {
            let client;
            try {
                client = await MiniMqtt.connect(url);
            } catch (error) {
                lastError = new Error('No se pudo contactar con el servidor de emparejamiento. Comprueba la conexión a Internet.');
                continue;
            }
            if (token !== generation) {
                client.close();
                return;
            }
            brokerClients = [client];
            try {
                await negotiate(client, session, peerKey, token);
                client.close();
                brokerClients = [];
                if (token === generation) setState('guest', session);
                return;
            } catch (error) {
                client.close();
                brokerClients = [];
                if (token !== generation) return;
                lastError = error;
                if (error.fatal) break;
            }
        }
        if (token === generation) setState('idle', null);
        throw lastError || new Error('No se pudo unir a la sala.');
    }

    function negotiate(client, session, peerKey, token) {
        return new Promise((resolve, reject) => {
            let answered = false;
            let attempts = 0;
            let retryTimer = null;
            let connectTimer = null;
            const finish = (error, fatal = false) => {
                clearInterval(retryTimer);
                clearTimeout(connectTimer);
                if (error) {
                    error.fatal = fatal;
                    reject(error);
                } else resolve();
            };

            client.subscribe(topic(session, 'peer', peerKey), async payload => {
                const message = parseSignal(payload);
                if (answered || token !== generation || !message ||
                    message.type !== 'offer' || typeof message.sdp !== 'string') return;
                if (message.hostUserId === localUserId) {
                    return finish(new Error('Eres el anfitrión de esta sala.'), true);
                }
                answered = true;
                clearInterval(retryTimer);

                const pc = createConnection();
                pc.addEventListener('datachannel', event => setupChannel(pc, event.channel, () => finish()));
                connectTimer = setTimeout(() => {
                    closeConnection(pc);
                    finish(new Error('Se encontró la sala, pero no se pudo abrir la conexión directa. ' +
                        'Los dos equipos deben estar en la misma red local.'), true);
                }, PEER_CONNECT_TIMEOUT);
                try {
                    await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp });
                    await pc.setLocalDescription(await pc.createAnswer());
                    await waitForIce(pc);
                    client.publish(topic(session, 'host'),
                        JSON.stringify({ type: 'answer', from: peerKey, sdp: pc.localDescription.sdp }));
                } catch (error) {
                    closeConnection(pc);
                    finish(new Error('No se pudo procesar la oferta del anfitrión: ' + error.message), true);
                }
            });

            const sendJoin = () => {
                if (token !== generation) return finish(new Error('Cancelado.'), true);
                if (attempts++ >= JOIN_ATTEMPTS) {
                    return finish(new Error(`No hay ninguna sala abierta con el ID ${session}.`));
                }
                client.publish(topic(session, 'host'), JSON.stringify({ type: 'join', from: peerKey }));
            };
            sendJoin();
            retryTimer = setInterval(sendJoin, JOIN_RETRY_MS);
        });
    }

    // ----- Común -----
    function leave() {
        generation++;
        brokerClients.forEach(client => client.close());
        brokerClients = [];
        hostPending.clear();
        peers.forEach(peer => {
            try { peer.channel.close(); } catch { /* ya cerrado */ }
        });
        peers.clear();
        [...connections].forEach(closeConnection);
        if (role !== 'idle') setState('idle', null);
        emit('peers', list());
    }

    function send(peer, message) {
        if (peer.channel.readyState !== 'open') return;
        try {
            peer.channel.send(JSON.stringify(message));
        } catch (error) {
            console.warn('No se pudo enviar a un nodo:', error.message);
        }
    }

    function broadcast(message, exceptPeer = null) {
        peers.forEach(peer => {
            if (peer !== exceptPeer) send(peer, message);
        });
    }

    function list() {
        return [...peers.values()].map(peer => ({ id: peer.id, userId: peer.userId }));
    }

    return { supported, init, on, host, join, leave, send, broadcast, list, getState };
})();
