'use strict';

// Ranking distribuido. Cada nodo guarda los resultados en su localStorage y
// los propaga por gossip a través de la red P2P (PeerNetwork):
//  - Al conectarse dos nodos se envían todo lo que conocen.
//  - Cuando un nodo recibe resultados nuevos o mejores, los guarda y los
//    reenvía al resto de sus vecinos. Lo que no cambia nada no se reenvía,
//    así la propagación termina aunque la red tenga ciclos.
// Cada nodo vuelve a corregir los resultados recibidos con sus propios
// exámenes, de modo que no se aceptan notas manipuladas.
window.Ranking = (() => {
    const SIZE = 100;
    const MAX_STORED = 1000;
    const SYNC_BATCH = 50;
    const DAY_MS = 24 * 3600 * 1000;
    const USER_KEY = 'testplatform.userId';
    const STORE_KEY = 'testplatform.ranking.v2';
    const USER_ID = /^USR-[A-Z0-9]{8}$/;
    const ENTRY_ID = /^[A-Za-z0-9]{12,32}$/;
    const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

    let exams = new Map();
    let memoryUserId = null;
    const changeListeners = new Set();

    function randomString(length) {
        const bytes = crypto.getRandomValues(new Uint8Array(length));
        return Array.from(bytes, byte => ALPHABET[byte % ALPHABET.length]).join('');
    }

    function getUserId() {
        try {
            let id = localStorage.getItem(USER_KEY);
            if (!USER_ID.test(id || '')) {
                id = 'USR-' + randomString(8);
                localStorage.setItem(USER_KEY, id);
            }
            return id;
        } catch {
            return memoryUserId || (memoryUserId = 'USR-' + randomString(8));
        }
    }

    // ----- Almacenamiento local: mejor resultado por usuario y test -----
    function readStore() {
        try {
            const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
            return new Map((Array.isArray(list) ? list : []).map(entry => [key(entry), entry]));
        } catch {
            return new Map();
        }
    }

    function writeStore(store) {
        const list = [...store.values()].sort(compare).slice(0, MAX_STORED);
        try {
            localStorage.setItem(STORE_KEY, JSON.stringify(list));
        } catch (error) {
            console.warn('No se pudo guardar el ranking:', error.message);
        }
    }

    const key = entry => `${entry.userId}|${entry.test}`;

    // Orden total: puntuación ↓, aciertos ↓, fallos ↑, duración ↑, fecha ↑, id
    function compare(a, b) {
        return b.score - a.score || b.correct - a.correct || a.incorrect - b.incorrect ||
            a.durationMs - b.durationMs || a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
    }

    // ----- Validación y corrección con los exámenes locales -----
    function grade(exam, answers) {
        let correct = 0;
        let incorrect = 0;
        exam.preguntas.forEach((question, index) => {
            if (!(index in answers)) return;
            if (question.opciones.find(option => option.correcta).id === answers[index]) correct++;
            else incorrect++;
        });
        const total = exam.preguntas.length;
        return {
            total,
            correct,
            incorrect,
            unanswered: total - correct - incorrect,
            score: Math.round((correct / total) * 100)
        };
    }

    function normalize(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const { id, userId, test, answers, durationMs, date } = raw;
        const exam = typeof test === 'string' ? exams.get(test) : null;
        const time = typeof date === 'string' ? Date.parse(date) : NaN;
        if (typeof id !== 'string' || !ENTRY_ID.test(id) ||
            typeof userId !== 'string' || !USER_ID.test(userId) || !exam ||
            !answers || typeof answers !== 'object' || Array.isArray(answers) ||
            !Number.isFinite(durationMs) || durationMs < 0 || durationMs > DAY_MS ||
            !Number.isFinite(time) || time > Date.now() + DAY_MS) {
            return null;
        }
        const cleanAnswers = {};
        exam.preguntas.forEach((question, index) => {
            const answer = answers[index];
            if (question.opciones.some(option => option.id === answer)) cleanAnswers[index] = answer;
        });
        return {
            id,
            userId,
            test,
            testTitle: exam.titulo,
            answers: cleanAnswers,
            durationMs: Math.round(durationMs),
            date: new Date(time).toISOString(),
            ...grade(exam, cleanAnswers)
        };
    }

    // Devuelve las entradas que han mejorado el estado local
    function merge(rawEntries) {
        const store = readStore();
        const changed = [];
        rawEntries.forEach(raw => {
            const entry = normalize(raw);
            if (!entry) return;
            const previous = store.get(key(entry));
            if (!previous || compare(entry, previous) < 0) {
                store.set(key(entry), entry);
                changed.push(entry);
            }
        });
        if (changed.length) {
            writeStore(store);
            notify();
        }
        return changed;
    }

    function notify() {
        changeListeners.forEach(callback => callback());
    }

    function onChange(callback) {
        changeListeners.add(callback);
    }

    // ----- Protocolo gossip -----
    function syncPeer(peer) {
        const entries = [...readStore().values()];
        for (let index = 0; index < entries.length; index += SYNC_BATCH) {
            PeerNetwork.send(peer, { type: 'entries', entries: entries.slice(index, index + SYNC_BATCH) });
        }
    }

    function handleMessage(message, peer) {
        if (message.type !== 'entries' || !Array.isArray(message.entries)) return;
        const changed = merge(message.entries.slice(0, SYNC_BATCH));
        if (changed.length) PeerNetwork.broadcast({ type: 'entries', entries: changed }, peer);
    }

    // Se llama cuando el catálogo ya está cargado: sin exámenes no se puede validar
    function init(examMap) {
        exams = examMap;
        PeerNetwork.init(getUserId());
        PeerNetwork.on('open', syncPeer);
        PeerNetwork.on('message', handleMessage);
        // Otras pestañas del mismo navegador comparten el localStorage
        window.addEventListener('storage', event => {
            if (event.key === STORE_KEY) notify();
        });
    }

    // attempt: { test, answers, durationMs }
    function submit(attempt) {
        const entry = normalize({
            id: randomString(16),
            userId: getUserId(),
            test: attempt.test,
            answers: attempt.answers,
            durationMs: attempt.durationMs,
            date: new Date().toISOString()
        });
        if (!entry) throw new Error('Resultado no válido.');
        const improved = merge([entry]).length > 0;
        if (improved) PeerNetwork.broadcast({ type: 'entries', entries: [entry] });
        const position = list('').findIndex(item => item.userId === entry.userId && item.test === entry.test) + 1;
        return { entry, improved, position: position || null, peers: PeerNetwork.list().length };
    }

    function list(test = '') {
        return [...readStore().values()]
            .filter(entry => !test || entry.test === test)
            .sort(compare)
            .slice(0, SIZE)
            .map((entry, index) => ({ position: index + 1, ...entry }));
    }

    function formatDuration(ms) {
        const totalSeconds = Math.max(0, Math.floor(ms / 1000));
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        const pad = value => String(value).padStart(2, '0');
        return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
    }

    return { SIZE, init, getUserId, submit, list, onChange, formatDuration };
})();
