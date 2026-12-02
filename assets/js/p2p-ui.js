'use strict';

// Interfaz de salas P2P: «Generar ID» (anfitrión) y «Unirse» con un ID.
document.addEventListener('DOMContentLoaded', () => {
    const $ = id => document.getElementById(id);
    const panel = $('p2pPanel');
    const status = $('p2pStatus');
    const peersList = $('p2pPeers');
    const message = $('p2pMessage');
    const headerPeers = $('headerPeers');
    const statusDot = document.querySelector('.header .status-dot');

    const setup = $('p2pSetup');
    const session = $('p2pSession');
    const sessionRole = $('p2pRole');
    const sessionIdEl = $('p2pSessionId');
    const hostButton = $('p2pHost');
    const joinForm = $('p2pJoinForm');
    const joinInput = $('p2pJoinInput');
    const joinButton = $('p2pJoin');

    function say(text, isError = false) {
        message.textContent = text;
        message.classList.toggle('is-error', isError);
    }

    if (!PeerNetwork.supported) {
        panel.querySelectorAll('button, input').forEach(element => { element.disabled = true; });
        say('Este navegador no admite WebRTC: el ranking solo mostrará los resultados locales.', true);
        return;
    }

    function setBusy(busy) {
        hostButton.disabled = joinButton.disabled = joinInput.disabled = busy;
    }

    hostButton.addEventListener('click', async () => {
        setBusy(true);
        say('Abriendo la sala…');
        try {
            const id = await PeerNetwork.host();
            if (id) say(`Sala abierta. Comparte el ID ${id} con los demás equipos.`);
        } catch (error) {
            say(error.message, true);
        } finally {
            setBusy(false);
        }
    });

    // Solo letras y números, en mayúsculas, máximo 8
    joinInput.addEventListener('input', () => {
        joinInput.value = joinInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    });

    joinForm.addEventListener('submit', async event => {
        event.preventDefault();
        setBusy(true);
        say(`Buscando la sala ${joinInput.value}…`);
        try {
            await PeerNetwork.join(joinInput.value);
            if (PeerNetwork.getState().role === 'guest') {
                joinInput.value = '';
                say('Conectado al anfitrión. Sincronizando resultados…');
            }
        } catch (error) {
            say(error.message, true);
        } finally {
            setBusy(false);
        }
    });

    $('p2pLeave').addEventListener('click', () => {
        say('Has salido de la sala. Los resultados recibidos se conservan en este navegador.');
        PeerNetwork.leave();
    });

    $('p2pCopy').addEventListener('click', async () => {
        const id = sessionIdEl.textContent;
        try {
            await navigator.clipboard.writeText(id);
            say('ID copiado al portapapeles.');
        } catch {
            // En HTTP sin HTTPS la API del portapapeles no está disponible
            say(`No se pudo copiar automáticamente. El ID es ${id}.`);
        }
    });

    let previousRole = 'idle';

    function updateStatus() {
        const { role, sessionId, brokers } = PeerNetwork.getState();
        if (previousRole === 'guest' && role === 'idle' && !message.textContent.startsWith('Has salido')) {
            say('Se ha perdido la conexión con el anfitrión. Los resultados recibidos se conservan; ' +
                'vuelve a unirte con el ID cuando la sala esté abierta.', true);
        }
        previousRole = role;
        const count = PeerNetwork.list().length;
        const inSession = role === 'hosting' || role === 'guest';

        setup.hidden = inSession;
        session.hidden = !inSession;
        sessionIdEl.textContent = sessionId || '--------';
        sessionRole.textContent = role === 'hosting' ? 'Eres el anfitrión de la sala' : 'Conectado a la sala';
        $('p2pLeave').textContent = role === 'hosting' ? 'Cerrar sala' : 'Salir';
        $('p2pCopy').hidden = !inSession;

        const label = `${count} ${count === 1 ? 'nodo' : 'nodos'}`;
        let text = 'Sin conexiones';
        if (role === 'connecting-host') text = 'Abriendo sala…';
        else if (role === 'joining') text = `Uniéndose a ${sessionId}…`;
        else if (role === 'hosting') {
            text = `Sala ${sessionId} · ${label}`;
            if (!brokers) text += ' · sin emparejamiento';
        } else if (role === 'guest') text = `Sala ${sessionId} · conectado`;
        status.textContent = text;
        status.classList.toggle('is-online', inSession);

        headerPeers.textContent = sessionId && inSession ? `Sala ${sessionId} · ${label}` : label;
        statusDot.classList.toggle('is-offline', count === 0);
    }

    PeerNetwork.on('state', updateStatus);

    PeerNetwork.on('peers', peers => {
        peersList.replaceChildren(...peers.map(peer => {
            const item = document.createElement('li');
            item.textContent = peer.userId || 'Nodo sin identificar';
            return item;
        }));
        updateStatus();
    });

    PeerNetwork.on('open', () => {
        if (PeerNetwork.getState().role === 'hosting') say('Se ha unido un nuevo equipo a la sala.');
    });

    // Al cerrar la página se avisa a los nodos cerrando las conexiones
    window.addEventListener('pagehide', () => PeerNetwork.leave());

    updateStatus();
});
