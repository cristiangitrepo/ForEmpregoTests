'use strict';

// Cliente MQTT 3.1.1 mínimo sobre WebSocket, sin librerías.
// Solo implementa lo necesario para la señalización P2P: conectar,
// suscribirse y publicar con QoS 0, más el keepalive.
window.MiniMqtt = (() => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const KEEPALIVE_S = 60;
    const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

    const utf8String = text => {
        const bytes = encoder.encode(text);
        return [bytes.length >> 8, bytes.length & 255, ...bytes];
    };

    function packet(header, body) {
        const length = [];
        let remaining = body.length;
        do {
            let digit = remaining % 128;
            remaining = Math.floor(remaining / 128);
            if (remaining > 0) digit |= 128;
            length.push(digit);
        } while (remaining > 0);
        return new Uint8Array([header, ...length, ...body]);
    }

    function randomClientId() {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        return 'tp' + Array.from(bytes, byte => ALPHABET[byte % ALPHABET.length]).join('');
    }

    // Resuelve con un cliente cuando el broker acepta la conexión (CONNACK)
    function connect(url, { timeout = 6000 } = {}) {
        return new Promise((resolve, reject) => {
            let socket;
            try {
                socket = new WebSocket(url, ['mqtt']);
            } catch (error) {
                reject(error);
                return;
            }
            socket.binaryType = 'arraybuffer';

            const handlers = new Map(); // topic -> callback(payload)
            let buffer = new Uint8Array(0);
            let nextPacketId = 0;
            let pingTimer = null;
            let connected = false;
            let closedByUser = false;
            let closeCallback = () => {};

            const timer = setTimeout(() => fail(new Error(`Tiempo de espera agotado con ${url}`)), timeout);

            function fail(error) {
                if (connected) return;
                clearTimeout(timer);
                closedByUser = true;
                try { socket.close(); } catch { /* ya cerrado */ }
                reject(error);
            }

            const send = bytes => {
                if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
            };

            const client = {
                url,
                subscribe(topic, callback) {
                    handlers.set(topic, callback);
                    const id = nextPacketId = (nextPacketId % 65535) + 1; // 1..65535
                    send(packet(0x82, [id >> 8, id & 255, ...utf8String(topic), 0]));
                },
                publish(topic, text) {
                    send(packet(0x30, [...utf8String(topic), ...encoder.encode(text)]));
                },
                onClose(callback) {
                    closeCallback = callback;
                },
                close() {
                    closedByUser = true;
                    clearInterval(pingTimer);
                    send(new Uint8Array([0xe0, 0])); // DISCONNECT
                    try { socket.close(); } catch { /* ya cerrado */ }
                }
            };

            function handle(header, body) {
                const type = header >> 4;
                if (type === 2) { // CONNACK
                    if (body[1] !== 0) return fail(new Error(`El broker rechazó la conexión (código ${body[1]})`));
                    connected = true;
                    clearTimeout(timer);
                    pingTimer = setInterval(() => send(new Uint8Array([0xc0, 0])), KEEPALIVE_S * 500);
                    resolve(client);
                } else if (type === 3) { // PUBLISH
                    const topicLength = (body[0] << 8) | body[1];
                    const topic = decoder.decode(body.subarray(2, 2 + topicLength));
                    let offset = 2 + topicLength;
                    if ((header >> 1) & 3) offset += 2; // QoS > 0 incluye packet id
                    const callback = handlers.get(topic);
                    if (callback) {
                        try {
                            callback(decoder.decode(body.subarray(offset)));
                        } catch (error) {
                            console.error(error);
                        }
                    }
                }
                // SUBACK y PINGRESP no requieren acción
            }

            socket.addEventListener('open', () => {
                // CONNECT: protocolo "MQTT" nivel 4, sesión limpia, keepalive
                send(packet(0x10, [...utf8String('MQTT'), 4, 0x02, 0, KEEPALIVE_S, ...utf8String(randomClientId())]));
            });

            socket.addEventListener('message', event => {
                const chunk = new Uint8Array(event.data);
                const merged = new Uint8Array(buffer.length + chunk.length);
                merged.set(buffer);
                merged.set(chunk, buffer.length);
                buffer = merged;

                // Un mensaje WebSocket puede traer varios paquetes MQTT o uno incompleto
                while (buffer.length >= 2) {
                    let multiplier = 1;
                    let length = 0;
                    let index = 1;
                    let byte;
                    do {
                        if (index >= buffer.length) return;
                        byte = buffer[index++];
                        length += (byte & 127) * multiplier;
                        multiplier *= 128;
                    } while (byte & 128);
                    if (buffer.length < index + length) return;
                    const header = buffer[0];
                    const body = buffer.slice(index, index + length);
                    buffer = buffer.slice(index + length);
                    handle(header, body);
                }
            });

            socket.addEventListener('error', () => fail(new Error(`No se pudo conectar con ${url}`)));

            socket.addEventListener('close', () => {
                clearInterval(pingTimer);
                if (!connected) fail(new Error(`Conexión cerrada por ${url}`));
                else if (!closedByUser) closeCallback();
            });
        });
    }

    return { connect };
})();
